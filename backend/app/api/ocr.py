from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException

from app.api.language import detect_language_for_image
from app.core import concurrency as _concurrency
from app.schemas.ocr import ManualRegionRequest, OcrCorrectionRequest, OcrOptions
from app.services.detection.bubble_detector import detect_bubbles, match_regions_to_bubbles
from app.services.ocr.bubble_ocr import (
    is_weak_text,
    refine_ocr_with_bubbles,
    text_quality,
)
from app.services.regions.region_classifier import classify_region
from app.services.regions.grouping import group_text_regions
from app.services.diagnostics.debug_overlay import debug_overlay
from app.services.intake.image_preprocessing import ocr_variants
from app.services.ocr.ocr_engine import recognize_image
from app.services.segmentation.segmented_inference import (
    detect_bubbles_segmented,
    recognize_image_segmented,
)
from app.services.removal.text_segmentation import crop_polygon
from app.storage.local_storage import new_id, store, timed
from app.utils.geometry import bbox_to_polygon, polygon_to_bbox, text_orientation
from app.utils.image_utils import read_image_bgr, write_image
from app.utils.language_utils import normalize_source_lang

logger = logging.getLogger(__name__)

router = APIRouter()


def _image_for_ocr(image_id: str, use_preprocessed: bool):
    meta = store.load_meta(image_id)
    pre = store.output_dir(image_id) / "preprocessed.png"
    if use_preprocessed and pre.exists():
        return read_image_bgr(pre), meta
    return read_image_bgr(meta["original_path"]), meta


def _status(conf: float, threshold: float, text: str) -> str:
    if not text:
        return "failed"
    if conf < threshold:
        return "low_confidence"
    return "ok"


def _merge_ocr_lines(
    results: list[dict], orientation: str, language: str
) -> tuple[str, float]:
    """Join every line/fragment returned for one crop in reading order.

    The previous retry kept only the single most confident fragment, which
    truncated multi-line names and dialogue.  This keeps the whole crop result.
    """
    items: list[tuple[list[int], str, float]] = []
    for result in results:
        text = (result.get("text") or "").strip()
        if not text:
            continue
        polygon = result.get("polygon") or []
        try:
            bbox = polygon_to_bbox(polygon) if polygon else [0, 0, 0, 0]
        except (TypeError, ValueError):
            bbox = [0, 0, 0, 0]
        items.append((bbox, text, float(result.get("confidence") or 0.0)))
    if not items:
        return "", 0.0
    if orientation == "vertical":
        items.sort(key=lambda item: (-item[0][0], item[0][1]))
    else:
        items.sort(key=lambda item: (item[0][1], item[0][0]))
    # Drop a fragment that is only a substring of a longer fragment.
    filtered: list[tuple[list[int], str, float]] = []
    for item in sorted(items, key=lambda value: len(value[1]), reverse=True):
        if any(item[1] != other[1] and item[1] in other[1] for other in items):
            continue
        filtered.append(item)
    if orientation == "vertical":
        filtered.sort(key=lambda item: (-item[0][0], item[0][1]))
    else:
        filtered.sort(key=lambda item: (item[0][1], item[0][0]))
    separator = (
        " "
        if language == "en"
        or any(char.isascii() and char.isalpha() for _, text, _ in filtered for char in text)
        else ""
    )
    text = separator.join(item[1] for item in filtered)
    weights = [max(1, len(item[1])) for item in filtered]
    confidence = sum(
        item[2] * weight for item, weight in zip(filtered, weights)
    ) / max(1, sum(weights))
    return text, confidence


def _retry_score(text: str, confidence: float, language: str) -> float:
    if not text:
        return 0.0
    quality = text_quality(text, language)
    return confidence * quality * min(len(text), 24)


def _needs_region_retry(
    text: str, confidence: float, status: str, language: str, threshold: float
) -> bool:
    if status in ("failed", "low_confidence"):
        return True
    if confidence < max(0.75, threshold):
        return True
    return is_weak_text(text, language)


def _retry_region(
    image,
    polygon: list[list[float]],
    language: str,
    text: str,
    confidence: float,
) -> tuple[str, float, str]:
    crop = crop_polygon(image, polygon, pad=6)
    if crop.size == 0:
        return text, confidence, "original"
    orientation = text_orientation(polygon)
    best_text, best_confidence, best_variant = text, confidence, "original"
    best_score = _retry_score(text, confidence, language)
    for name, variant_image in ocr_variants(crop).items():
        try:
            # Tall vertical columns are segmented like the full page; the
            # returned coordinates stay local to this crop.
            retry, _segmentation = recognize_image_segmented(
                variant_image, language, recognizer=recognize_image
            )
        except Exception:  # noqa: BLE001
            continue
        candidate_text, candidate_confidence = _merge_ocr_lines(
            retry, orientation, language
        )
        if not candidate_text:
            continue
        score = _retry_score(candidate_text, candidate_confidence, language)
        # Require a clear improvement.  This stops a confident-looking short
        # fragment from replacing a correct full line.
        if score > best_score * 1.08 or (best_score <= 0 < score):
            logger.debug(
                "region retry accepted variant=%s %r(%.3f) -> %r(%.3f)",
                name,
                best_text,
                best_confidence,
                candidate_text,
                candidate_confidence,
            )
            best_text = candidate_text
            best_confidence = candidate_confidence
            best_variant = name
            best_score = score
    return best_text, best_confidence, best_variant


def run_ocr(options: OcrOptions):
    """OCR under the global sync slot.

    The async primary endpoint already gates on its asyncio semaphore before
    calling this in a thread; acquiring the threading semaphore here too
    means sync (/process) and async callers share ONE OCR limit (default 1)
    instead of each getting their own. Nested acquisition by a single
    caller is deadlock-free: it serializes on whichever gate frees last.
    """
    with _concurrency.ocr_sync_slot():
        return _run_ocr_impl(options)


@router.post("/ocr")
def _run_ocr_impl(options: OcrOptions):
    try:
        image, meta = _image_for_ocr(options.image_id, options.use_preprocessed)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    requested_language = options.language or meta.get("source_lang") or "ja"
    language_detection = None
    segmentation: dict | None = None

    def full_ocr(language_code: str) -> list[dict]:
        """Recognise the whole page, splitting it before the model input cap."""

        nonlocal segmentation
        regions, metadata = recognize_image_segmented(
            image, language_code, recognizer=recognize_image
        )
        segmentation = metadata
        return regions

    t0 = timed()
    model_t0 = timed()
    if requested_language.strip().lower() == "auto":
        saved_detection = meta.get("language_detection")
        if meta.get("source_lang") != "auto" and saved_detection:
            language_detection = saved_detection
            lang = normalize_source_lang(meta["source_lang"])
            try:
                raw = full_ocr(lang)
            except Exception as exc:  # noqa: BLE001
                store.bump_stat("ocr_failed")
                raise HTTPException(500, f"OCR failed: {exc}") from exc
        else:
            language_detection = detect_language_for_image(options.image_id, image)
            lang = language_detection["language"]
            # Missing ``regions_complete`` means an older/synthetic detection
            # payload whose regions already cover the image.
            if language_detection.get("regions_complete", True) and language_detection.get(
                "regions"
            ):
                # The language probe already recognised the whole page.
                raw = language_detection["regions"]
                segmentation = language_detection.get("segmentation")
            else:
                try:
                    raw = full_ocr(lang)
                except Exception as exc:  # noqa: BLE001
                    store.bump_stat("ocr_failed")
                    raise HTTPException(500, f"OCR failed: {exc}") from exc
    else:
        lang = normalize_source_lang(requested_language)
        try:
            raw = full_ocr(lang)
        except Exception as exc:  # noqa: BLE001
            store.bump_stat("ocr_failed")
            raise HTTPException(500, f"OCR failed: {exc}") from exc
        if meta.get("source_lang") != lang:
            meta["source_lang"] = lang
            store.save_meta(options.image_id, meta)
    model_elapsed = round((timed() - model_t0) * 1000, 1)
    original_image = read_image_bgr(meta["original_path"])
    original_height, original_width = original_image.shape[:2]
    scale_x = original_width / image.shape[1]
    scale_y = original_height / image.shape[0]
    warnings: list[str] = (
        list(language_detection.get("warnings", [])) if language_detection else []
    )
    if segmentation:
        warnings.extend(segmentation.get("warnings") or [])

    # Keep everything in the coordinate space of the image that was actually
    # passed to OCR.  The preprocessing step may have resized or rotated it.
    working: list[dict] = []
    for i, item in enumerate(raw):
        poly = item.get("polygon") or []
        if len(poly) < 3:
            continue
        text = (item.get("text") or "").strip()
        confidence = float(item.get("confidence") or 0.0)
        working.append(
            {
                "region_id": f"ocr_{i:03d}",
                "text": text,
                "bbox": polygon_to_bbox(poly),
                "polygon": [[float(point[0]), float(point[1])] for point in poly],
                "confidence": confidence,
                "orientation": text_orientation(poly),
                "language": lang,
                "status": _status(confidence, options.confidence_threshold, text),
                "enabled": True,
                "preprocess_variant": "original",
            }
        )

    bubble_t0 = timed()
    bubbles: list[dict] = []
    bubble_diagnostics = None
    bubble_detection_ms = 0
    bubble_refine_ms = 0
    if (options.bubble_refinement or options.region_type_detection) and not options.region_ids:
        try:
            bubbles, bubble_warnings = detect_bubbles_segmented(
                image, working, detector=detect_bubbles
            )
            warnings.extend(bubble_warnings)
            bubble_detection_ms = round((timed() - bubble_t0) * 1000, 1)
            if options.bubble_refinement:
                b_refine_t0 = timed()
                working, refine_warnings, bubble_diagnostics = refine_ocr_with_bubbles(
                    image, working, bubbles, lang, options.confidence_threshold
                )
                bubble_refine_ms = round((timed() - b_refine_t0) * 1000, 1)
                warnings.extend(refine_warnings)
            if options.region_type_detection:
                working, match_warnings = match_regions_to_bubbles(
                    working,
                    bubbles,
                    image_shape=image.shape[:2],
                    image_bgr=image,
                )
                warnings.extend(match_warnings)
        except Exception as exc:  # noqa: BLE001
            warnings.append(f"Speech-bubble OCR refinement was skipped: {exc}")
            bubble_detection_ms = 0
            bubble_refine_ms = 0

    bubble_region_ids = set(
        (bubble_diagnostics or {}).get("handled_region_ids") or []
    )
    if options.retry_low_confidence:
        for region in working:
            if options.bubble_refinement and region["region_id"] in bubble_region_ids:
                # Bubble crops already retried this line with balloon context.
                continue
            if not _needs_region_retry(
                region.get("text") or "",
                float(region.get("confidence") or 0.0),
                region.get("status") or "",
                lang,
                options.confidence_threshold,
            ):
                continue
            text, confidence, variant = _retry_region(
                image,
                region["polygon"],
                lang,
                region.get("text") or "",
                float(region.get("confidence") or 0.0),
            )
            if variant != "original" and text != (region.get("text") or ""):
                warnings.append(
                    f"{region['region_id']} improved with preprocess '{variant}': "
                    f"{region.get('text')!r} -> {text!r}"
                )
            region["text"] = text
            region["confidence"] = confidence
            region["preprocess_variant"] = variant
            region["status"] = _status(confidence, options.confidence_threshold, text)

    regions = []
    for region in working:
        original_poly = [
            [float(point[0]) * scale_x, float(point[1]) * scale_y]
            for point in region["polygon"]
        ]
        regions.append(
            {
                **region,
                "bbox": polygon_to_bbox(original_poly),
                "polygon": original_poly,
                "status": _status(
                    float(region.get("confidence") or 0.0),
                    options.confidence_threshold,
                    region.get("text") or "",
                ),
            }
        )

    # ── Classify each region (SFX / branding / dialogue) ──────────────
    prev_texts: list[str] = []
    for region in regions:
        classify_region(
            region,
            image_width=original_width,
            image_height=original_height,
            prev_texts=prev_texts,
        )
        prev_texts.append(region.get("text") or "")

    if options.region_ids:
        allow = set(options.region_ids)
        regions = [r for r in regions if r["region_id"] in allow]

    translation_units = group_text_regions(regions, source_code=lang)
    elapsed = round((timed() - t0) * 1000, 1)
    vis = debug_overlay(original_image, regions)
    write_image(store.output_dir(options.image_id) / "ocr_vis.png", vis)
    low = sum(1 for r in regions if r["status"] != "ok")
    payload = {
        "image_id": options.image_id,
        "regions": regions,
        "translation_units": translation_units,
        "translation_unit_count": len(translation_units),
        "image_width": original_width,
        "image_height": original_height,
        "coordinate_space": "original",
        "elapsed_ms": elapsed,
        "engine": "paddleocr",
        "language": lang,
        "low_confidence_count": low,
        "warnings": warnings,
        "segmentation": segmentation,
        "bubble_refinement": bubble_diagnostics,
        "bubble_detection_ms": bubble_detection_ms if 'bubble_detection_ms' in dir() else 0,
        "bubble_refine_ms": bubble_refine_ms if 'bubble_refine_ms' in dir() else 0,
        "model_init_ms": model_elapsed,
        "language_detection": (
            {key: value for key, value in language_detection.items() if key != "regions"}
            if language_detection
            else None
        ),
        "visualization_url": store.artifact_url(options.image_id, "ocr_vis.png"),
        "json_url": store.artifact_url(options.image_id, "ocr.json"),
    }
    store.save_json(options.image_id, "ocr.json", payload)
    store.bump_stat("ocr_success" if regions else "ocr_failed", elapsed)
    return payload


@router.post("/ocr/region")
def ocr_manual_region(req: ManualRegionRequest):
    try:
        image, meta = _image_for_ocr(req.image_id, False)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    poly = req.polygon or (bbox_to_polygon(req.bbox) if req.bbox else None)
    if not poly:
        raise HTTPException(400, "polygon or bbox is required")
    requested_language = req.language or meta.get("source_lang") or "ja"
    t0 = timed()
    crop = crop_polygon(image, poly, pad=6)
    if requested_language.strip().lower() == "auto":
        saved_detection = meta.get("language_detection")
        if meta.get("source_lang") != "auto" and saved_detection:
            lang = normalize_source_lang(meta["source_lang"])
            try:
                raw = recognize_image(crop, lang)
            except Exception as exc:  # noqa: BLE001
                raise HTTPException(500, f"OCR failed: {exc}") from exc
        else:
            language_detection = detect_language_for_image(req.image_id, crop)
            lang = language_detection["language"]
            raw = language_detection["regions"]
    else:
        lang = normalize_source_lang(requested_language)
        try:
            raw = recognize_image(crop, lang)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(500, f"OCR failed: {exc}") from exc
        if meta.get("source_lang") != lang:
            meta["source_lang"] = lang
            store.save_meta(req.image_id, meta)
    text = raw[0]["text"] if raw else ""
    conf = float(raw[0]["confidence"]) if raw else 0.0
    existing = store.load_json(req.image_id, "ocr.json") or {
        "image_id": req.image_id,
        "regions": [],
        "engine": "paddleocr",
        "language": lang,
        "warnings": [],
    }
    existing["language"] = lang
    image_height, image_width = image.shape[:2]
    existing["image_width"] = image_width
    existing["image_height"] = image_height
    existing["coordinate_space"] = "original"
    if language_detection:
        existing["language_detection"] = {
            key: value for key, value in language_detection.items() if key != "regions"
        }
    region = {
        "region_id": new_id("ocr"),
        "text": text,
        "bbox": polygon_to_bbox(poly),
        "polygon": poly,
        "confidence": conf,
        "orientation": text_orientation(poly),
        "language": lang,
        "status": "manual" if text else "failed",
        "enabled": True,
        "preprocess_variant": "manual_crop",
    }
    existing["regions"].append(region)
    existing["elapsed_ms"] = round((timed() - t0) * 1000, 1)
    existing["low_confidence_count"] = sum(1 for r in existing["regions"] if r.get("status") != "ok")
    vis = debug_overlay(image, existing["regions"])
    write_image(store.output_dir(req.image_id) / "ocr_vis.png", vis)
    existing["visualization_url"] = store.artifact_url(req.image_id, "ocr_vis.png")
    store.save_json(req.image_id, "ocr.json", existing)
    return {"region": region, **{k: existing[k] for k in existing if k != "regions"}, "regions": existing["regions"]}


@router.post("/ocr/correct")
def correct_ocr(req: OcrCorrectionRequest):
    data = store.load_json(req.image_id, "ocr.json")
    if not data:
        raise HTTPException(404, "No OCR results to correct. Run OCR first.")
    found = False
    for region in data["regions"]:
        if region["region_id"] == req.region_id:
            region["text"] = req.text
            region["status"] = "manual"
            found = True
            break
    if not found:
        raise HTTPException(404, "region_id not found")
    store.save_json(req.image_id, "ocr.json", data)
    return data


@router.post("/ocr/update")
def update_ocr(payload: dict):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    existing = store.load_json(image_id, "ocr.json") or {"regions": []}
    if "regions" in payload:
        existing["regions"] = payload["regions"]
    store.save_json(image_id, "ocr.json", existing)
    return existing
