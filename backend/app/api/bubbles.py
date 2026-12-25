from __future__ import annotations

import cv2
import numpy as np
from fastapi import APIRouter, HTTPException

from app.services.detection.panel_detector import detect_panels
from app.services.detection.bubble_detector import (
    REGION_TYPES,
    match_regions_to_bubbles,
)
from app.services.segmentation.segmented_inference import detect_bubbles_segmented
from app.storage.local_storage import store, timed
from app.utils.geometry import polygon_to_bbox
from app.utils.image_utils import read_image_bgr, write_image

router = APIRouter()

_BUBBLE_COLORS = {
    "speech_bubble": (60, 210, 105),
    "narration_box": (35, 175, 245),
    "sound_effect": (220, 95, 220),
    "page_number": (120, 120, 220),
    "unknown": (160, 160, 160),
}


def _visualize_bubbles(image, bubbles):
    output = image.copy()
    for bubble in bubbles:
        kind = bubble.get("bubble_type", bubble.get("kind", "unknown"))
        color = _BUBBLE_COLORS.get(kind, _BUBBLE_COLORS["unknown"])
        points = np.rint(np.asarray(bubble["polygon"], dtype=float)).astype(np.int32)
        cv2.polylines(output, [points], True, color, 2, cv2.LINE_AA)
        x, y = bubble["bbox"][:2]
        cv2.putText(
            output,
            f'{bubble["bubble_id"]} {kind}',
            (int(x), max(14, int(y) - 5)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.45,
            color,
            1,
            cv2.LINE_AA,
        )
    return output


def _sync_ocr_speech_filter(
    image_id: str,
    matched_regions: list[dict],
    speech_bubbles_only: bool,
) -> None:
    ocr = store.load_json(image_id, "ocr.json")
    if not ocr or not ocr.get("regions"):
        return
    by_id = {
        region.get("region_id"): region
        for region in matched_regions
        if region.get("region_id")
    }
    for region in ocr["regions"]:
        matched = by_id.get(region.get("region_id"))
        if not matched:
            continue
        region["bubble_id"] = matched.get("bubble_id")
        region["bubble_type"] = matched.get("bubble_type", "unknown")
        region["region_type"] = matched.get("region_type", "unknown")
        if speech_bubbles_only:
            is_speech = (
                matched.get("region_type") == "speech_bubble"
                and matched.get("bubble_id") is not None
            )
            is_speech = is_speech and not (region.get("non_story_excluded") and not region.get("user_selected"))
            region["enabled"] = is_speech
            matched["enabled"] = is_speech
        else:
            # No filtering requested: keep (or restore) every matched region,
            # including non-speech lettering and regions whose bubble match
            # failed.  A previous explicit filtered run must not keep regions
            # hidden once filtering is turned back off.
            keep_off = bool(region.get("non_story_excluded")) and not region.get("user_selected")
            region["enabled"] = not keep_off
            matched["enabled"] = not keep_off
    store.save_json(image_id, "ocr.json", ocr)


def _normalize_bubbles(payload_bubbles, existing_bubbles):
    if not isinstance(payload_bubbles, list):
        raise HTTPException(400, "bubbles must be a list.")
    existing_by_id = {bubble.get("bubble_id"): bubble for bubble in existing_bubbles}
    normalized = []
    for bubble in payload_bubbles:
        if not isinstance(bubble, dict):
            raise HTTPException(400, "Each bubble must be an object.")
        bubble_id = bubble.get("bubble_id")
        polygon = bubble.get("polygon")
        if not bubble_id or not isinstance(polygon, list) or len(polygon) < 3:
            raise HTTPException(400, "Each bubble needs an ID and a polygon.")
        points = np.asarray(polygon, dtype=np.float64)
        if (
            points.ndim != 2
            or points.shape[1] != 2
            or not np.isfinite(points).all()
        ):
            raise HTTPException(400, f"Bubble {bubble_id} has invalid polygon coordinates.")
        kind = bubble.get("bubble_type", bubble.get("kind", "unknown"))
        if kind == "manual":
            kind = "unknown"
        if kind not in REGION_TYPES:
            raise HTTPException(400, f"Bubble {bubble_id} has invalid type: {kind}")
        normalized_bubble = {
            **bubble,
            "bubble_id": str(bubble_id),
            "polygon": points.tolist(),
            "bbox": polygon_to_bbox(points.tolist()),
            "kind": kind,
            "bubble_type": kind,
            "matched_region_ids": [],
        }
        previous = existing_by_id.get(bubble_id)
        if previous is None or (
            previous.get("polygon") != normalized_bubble["polygon"]
            or previous.get("kind", previous.get("bubble_type")) != kind
        ):
            normalized_bubble.update(
                {
                    "source": "manual",
                    "confidence": None,
                    "confidence_basis": "manual",
                    "evidence": {"manual": True},
                }
            )
        normalized.append(normalized_bubble)
    if len({bubble["bubble_id"] for bubble in normalized}) != len(normalized):
        raise HTTPException(400, "Bubble IDs must be unique.")
    return normalized


@router.post("/bubbles/detect")
def bubbles_detect(payload: dict):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    try:
        meta = store.load_meta(image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    t0 = timed()
    image = read_image_bgr(meta["original_path"])
    ocr = store.load_json(image_id, "ocr.json") or store.load_json(image_id, "detection.json")
    regions = list((ocr or {}).get("regions") or [])
    # Default: keep every OCR region (speech AND non-speech).  Filtering to
    # speech bubbles is an explicit opt-in so non-speech lettering is never
    # silently deleted from the cleaned image.
    speech_bubbles_only = bool(payload.get("speech_bubbles_only", False))
    diagnostics = {}
    output_dir = store.output_dir(image_id)
    debug_images = {}

    def save_debug_image(name, debug_image):
        image_name = f"bubble_debug_{name}.png"
        write_image(output_dir / image_name, debug_image)
        debug_images[name] = store.artifact_url(image_id, image_name)

    try:
        panel_boxes = [list(p["bbox"]) for p in detect_panels(image)[0]]
    except Exception:  # panel detection is only a hint; never block bubbles
        panel_boxes = []
    bubbles, warnings = detect_bubbles_segmented(
        image,
        regions,
        diagnostics=diagnostics,
        debug_callback=save_debug_image,
        speech_bubbles_only=speech_bubbles_only,
        panels=panel_boxes,
    )
    matched, match_warnings = match_regions_to_bubbles(
        regions,
        bubbles,
        diagnostics=diagnostics,
        image_shape=image.shape[:2],
        image_bgr=image,
    )
    warnings.extend(match_warnings)
    if payload.get("sync_ocr_enabled", True):
        _sync_ocr_speech_filter(image_id, matched, speech_bubbles_only)
    vis = _visualize_bubbles(image, bubbles)
    write_image(store.output_dir(image_id) / "bubbles_vis.png", vis)
    elapsed = round((timed() - t0) * 1000, 1)
    result = {
        "image_id": image_id,
        "bubbles": bubbles,
        "matched_regions": matched,
        "speech_bubbles_only": speech_bubbles_only,
        "warnings": warnings,
        "diagnostics": diagnostics,
        "debug_image_urls": debug_images,
        "elapsed_ms": elapsed,
        "visualization_url": store.artifact_url(image_id, "bubbles_vis.png"),
    }
    store.save_json(image_id, "bubbles.json", result)
    store.bump_stat("bubbles", elapsed)
    return result


@router.post("/bubbles/update")
def bubbles_update(payload: dict):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    existing = store.load_json(image_id, "bubbles.json") or {"bubbles": [], "matched_regions": []}
    if "bubbles" in payload:
        existing["bubbles"] = _normalize_bubbles(
            payload["bubbles"], existing.get("bubbles", [])
        )
        ocr = store.load_json(image_id, "ocr.json") or store.load_json(
            image_id, "detection.json"
        ) or {}
        try:
            meta = store.load_meta(image_id)
        except FileNotFoundError as exc:
            raise HTTPException(404, str(exc)) from exc
        image = read_image_bgr(meta["original_path"])
        regions, warnings = match_regions_to_bubbles(
            list(ocr.get("regions", [])),
            existing["bubbles"],
            image_shape=image.shape[:2],
            image_bgr=image,
        )
        speech_bubbles_only = bool(
            payload.get("speech_bubbles_only", existing.get("speech_bubbles_only", False))
        )
        if payload.get("sync_ocr_enabled", True):
            _sync_ocr_speech_filter(image_id, regions, speech_bubbles_only)
        existing["matched_regions"] = regions
        existing["warnings"] = warnings
        vis = _visualize_bubbles(image, existing["bubbles"])
        write_image(store.output_dir(image_id) / "bubbles_vis.png", vis)
        existing["visualization_url"] = store.artifact_url(image_id, "bubbles_vis.png")
    store.save_json(image_id, "bubbles.json", existing)
    return existing
