from __future__ import annotations

import cv2
import numpy as np
from fastapi import APIRouter, HTTPException

from app.services.bubble_detector import (
    REGION_TYPES,
    detect_bubbles,
    match_regions_to_bubbles,
)
from app.storage.local_storage import store, timed
from app.utils.geometry import polygon_to_bbox
from app.utils.image_utils import read_image_bgr, write_image

router = APIRouter()

_BUBBLE_COLORS = {
    "speech_bubble": (60, 210, 105),
    "narration_box": (35, 175, 245),
    "sound_effect": (220, 95, 220),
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
    regions = (ocr or {}).get("regions") or []
    bubbles, warnings = detect_bubbles(image, regions)
    matched, match_warnings = match_regions_to_bubbles(regions, bubbles)
    warnings.extend(match_warnings)
    vis = _visualize_bubbles(image, bubbles)
    write_image(store.output_dir(image_id) / "bubbles_vis.png", vis)
    elapsed = round((timed() - t0) * 1000, 1)
    result = {
        "image_id": image_id,
        "bubbles": bubbles,
        "matched_regions": matched,
        "warnings": warnings,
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
        regions, warnings = match_regions_to_bubbles(
            ocr.get("regions", []), existing["bubbles"]
        )
        existing["matched_regions"] = regions
        existing["warnings"] = warnings
        try:
            meta = store.load_meta(image_id)
        except FileNotFoundError as exc:
            raise HTTPException(404, str(exc)) from exc
        vis = _visualize_bubbles(read_image_bgr(meta["original_path"]), existing["bubbles"])
        write_image(store.output_dir(image_id) / "bubbles_vis.png", vis)
        existing["visualization_url"] = store.artifact_url(image_id, "bubbles_vis.png")
    store.save_json(image_id, "bubbles.json", existing)
    return existing
