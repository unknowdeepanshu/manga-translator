from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.api.language import detect_language_for_image
from app.schemas.ocr import ManualRegionRequest, OcrCorrectionRequest, OcrOptions
from app.services.image_composer import debug_overlay
from app.services.image_preprocessing import ocr_variants
from app.services.ocr_engine import recognize_image
from app.services.text_segmentation import crop_polygon
from app.storage.local_storage import new_id, store, timed
from app.utils.geometry import bbox_to_polygon, polygon_to_bbox, text_orientation
from app.utils.image_utils import read_image_bgr, write_image
from app.utils.language_utils import normalize_source_lang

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


@router.post("/ocr")
def run_ocr(options: OcrOptions):
    try:
        image, meta = _image_for_ocr(options.image_id, options.use_preprocessed)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    requested_language = options.language or meta.get("source_lang") or "ja"
    language_detection = None
    if requested_language.strip().lower() == "auto":
        saved_detection = meta.get("language_detection")
        if meta.get("source_lang") != "auto" and saved_detection:
            language_detection = saved_detection
            lang = normalize_source_lang(meta["source_lang"])
            try:
                raw = recognize_image(image, lang)
            except Exception as exc:  # noqa: BLE001
                store.bump_stat("ocr_failed")
                raise HTTPException(500, f"OCR failed: {exc}") from exc
        else:
            language_detection = detect_language_for_image(options.image_id, image)
            lang = language_detection["language"]
            raw = language_detection["regions"]
    else:
        lang = normalize_source_lang(requested_language)
        try:
            raw = recognize_image(image, lang)
        except Exception as exc:  # noqa: BLE001
            store.bump_stat("ocr_failed")
            raise HTTPException(500, f"OCR failed: {exc}") from exc
        if meta.get("source_lang") != lang:
            meta["source_lang"] = lang
            store.save_meta(options.image_id, meta)
    t0 = timed()
    original_image = read_image_bgr(meta["original_path"])
    original_height, original_width = original_image.shape[:2]
    scale_x = original_width / image.shape[1]
    scale_y = original_height / image.shape[0]
    warnings: list[str] = (
        list(language_detection.get("warnings", [])) if language_detection else []
    )

    regions = []
    for i, item in enumerate(raw):
        poly = item["polygon"]
        text = (item.get("text") or "").strip()
        conf = float(item.get("confidence") or 0.0)
        status = _status(conf, options.confidence_threshold, text)
        variant = "original"
        if options.retry_low_confidence and status in ("low_confidence", "failed"):
            crop = crop_polygon(image, poly, pad=6)
            best = (conf, text, "original")
            for name, variant_img in ocr_variants(crop).items():
                try:
                    retry = recognize_image(variant_img, lang)
                except Exception:
                    continue
                if not retry:
                    continue
                cand = max(retry, key=lambda r: float(r.get("confidence") or 0))
                score = float(cand.get("confidence") or 0)
                if score > best[0]:
                    best = (score, (cand.get("text") or "").strip(), name)
            conf, text, variant = best
            status = _status(conf, options.confidence_threshold, text)
            if variant != "original":
                warnings.append(f"det_{i:03d} improved with preprocess '{variant}'")
        original_poly = [
            [float(point[0]) * scale_x, float(point[1]) * scale_y]
            for point in poly
        ]
        regions.append(
            {
                "region_id": f"ocr_{i:03d}",
                "text": text,
                "bbox": polygon_to_bbox(original_poly),
                "polygon": original_poly,
                "confidence": conf,
                "orientation": text_orientation(poly),
                "language": lang,
                "status": status,
                "enabled": True,
                "preprocess_variant": variant,
            }
        )

    if options.region_ids:
        allow = set(options.region_ids)
        regions = [r for r in regions if r["region_id"] in allow]

    elapsed = round((timed() - t0) * 1000, 1)
    vis = debug_overlay(original_image, regions)
    write_image(store.output_dir(options.image_id) / "ocr_vis.png", vis)
    low = sum(1 for r in regions if r["status"] != "ok")
    payload = {
        "image_id": options.image_id,
        "regions": regions,
        "image_width": original_width,
        "image_height": original_height,
        "coordinate_space": "original",
        "elapsed_ms": elapsed,
        "engine": "paddleocr",
        "language": lang,
        "low_confidence_count": low,
        "warnings": warnings,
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
