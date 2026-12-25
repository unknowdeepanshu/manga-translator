from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.schemas.detection import DetectionOptions, DetectionResponse
from app.services.diagnostics.debug_overlay import debug_overlay
from app.services.detection.text_detector import detect_text_regions
from app.storage.local_storage import store, timed
from app.utils.image_utils import read_image_bgr, write_image

router = APIRouter()


def _load_image(image_id: str, use_preprocessed: bool = False):
    meta = store.load_meta(image_id)
    pre = store.output_dir(image_id) / "preprocessed.png"
    if use_preprocessed and pre.exists():
        return read_image_bgr(pre), meta
    return read_image_bgr(meta["original_path"]), meta


@router.post("/detection", response_model=DetectionResponse)
def run_detection(options: DetectionOptions):
    try:
        image, meta = _load_image(options.image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    t0 = timed()
    warnings: list[str] = []
    try:
        regions, tiled, segmentation = detect_text_regions(
            image, use_tiling=options.use_tiling, min_confidence=options.min_confidence
        )
    except Exception as exc:  # noqa: BLE001
        store.bump_stat("ocr_failed")
        raise HTTPException(500, f"Text detection failed: {exc}") from exc
    if segmentation:
        warnings.extend(segmentation.get("warnings") or [])
    elapsed = round((timed() - t0) * 1000, 1)
    vis = debug_overlay(image, regions)
    write_image(store.output_dir(options.image_id) / "detection_vis.png", vis)
    payload = {
        "image_id": options.image_id,
        "regions": regions,
        "count": len(regions),
        "elapsed_ms": elapsed,
        "tiled": tiled,
        "segmentation": segmentation,
        "visualization_url": store.artifact_url(options.image_id, "detection_vis.png"),
        "warnings": warnings,
        "language": options.language,
    }
    store.save_json(options.image_id, "detection.json", payload)
    store.bump_stat("detection", elapsed)
    return payload


@router.post("/detection/update")
def update_detection(payload: dict):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    existing = store.load_json(image_id, "detection.json") or {"regions": []}
    if "regions" in payload:
        existing["regions"] = payload["regions"]
        existing["count"] = len(payload["regions"])
    store.save_json(image_id, "detection.json", existing)
    try:
        image, _meta = _load_image(image_id)
        vis = debug_overlay(image, existing.get("regions") or [])
        write_image(store.output_dir(image_id) / "detection_vis.png", vis)
        existing["visualization_url"] = store.artifact_url(image_id, "detection_vis.png")
        store.save_json(image_id, "detection.json", existing)
    except Exception:
        pass
    return existing
