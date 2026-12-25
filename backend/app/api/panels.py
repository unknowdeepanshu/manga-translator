from __future__ import annotations

import cv2
import numpy as np
from fastapi import APIRouter, HTTPException

from app.services.detection.panel_detector import classify_region_layout, detect_panels, match_regions_to_panels
from app.storage.local_storage import store, timed
from app.utils.geometry import polygon_to_bbox
from app.utils.image_utils import read_image_bgr, write_image

router = APIRouter()

_PANEL_COLOR = (255, 170, 60)
_LAYOUT_COLORS = {
    "speech_bubble": (60, 210, 105),
    "floating_text": (90, 180, 255),
    "narration_box": (35, 175, 245),
    "sound_effect": (220, 95, 220),
    "unknown": (160, 160, 160),
}


def _visualize(image, panels, regions):
    output = image.copy()
    for panel in panels:
        points = np.rint(np.asarray(panel["polygon"], dtype=np.float64)).astype(np.int32)
        cv2.polylines(output, [points], True, _PANEL_COLOR, 2, cv2.LINE_AA)
        x, y = panel["bbox"][:2]
        cv2.putText(output, panel["panel_id"], (int(x) + 4, max(16, int(y) + 16)), cv2.FONT_HERSHEY_SIMPLEX, 0.55, _PANEL_COLOR, 2, cv2.LINE_AA)
    for region in regions:
        poly = region.get("polygon")
        if not poly or len(poly) < 3:
            continue
        layout = region.get("layout_type", "unknown")
        color = _LAYOUT_COLORS.get(layout, _LAYOUT_COLORS["unknown"])
        points = np.rint(np.asarray(poly, dtype=np.float64)).astype(np.int32)
        cv2.polylines(output, [points], True, color, 1, cv2.LINE_AA)
        x, y, _w, _h = region.get("bbox") or polygon_to_bbox(poly)
        label = f"{region.get('region_id','?')} {region.get('panel_id') or 'no-panel'}"
        cv2.putText(output, label, (int(x), max(12, int(y) - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.35, color, 1, cv2.LINE_AA)
    return output


def _normalize_panels(payload_panels, existing_panels):
    if not isinstance(payload_panels, list):
        raise HTTPException(400, "panels must be a list.")
    existing_by_id = {panel.get("panel_id"): panel for panel in existing_panels}
    normalized = []
    for panel in payload_panels:
        if not isinstance(panel, dict):
            raise HTTPException(400, "Each panel must be an object.")
        panel_id = panel.get("panel_id")
        polygon = panel.get("polygon")
        if not panel_id or not isinstance(polygon, list) or len(polygon) < 3:
            raise HTTPException(400, "Each panel needs an ID and a polygon.")
        points = np.asarray(polygon, dtype=np.float64)
        if points.ndim != 2 or points.shape[1] != 2 or not np.isfinite(points).all():
            raise HTTPException(400, f"Panel {panel_id} has invalid polygon coordinates.")
        bbox = polygon_to_bbox(points.tolist())
        previous = existing_by_id.get(panel_id, {})
        normalized.append({
            **previous,
            **panel,
            "panel_id": str(panel_id),
            "polygon": points.tolist(),
            "bbox": bbox,
            "bounding_box": bbox,
            "source": "manual" if previous.get("polygon") != points.tolist() else previous.get("source", "manual"),
            "confidence": previous.get("confidence") if previous.get("polygon") == points.tolist() else None,
            "ocr_region_ids": list(panel.get("ocr_region_ids") or []),
        })
    if len({panel["panel_id"] for panel in normalized}) != len(normalized):
        raise HTTPException(400, "Panel IDs must be unique.")
    return normalized


@router.post("/panels/detect")
def panels_detect(payload: dict):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    try:
        meta = store.load_meta(image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    t0 = timed()
    image = read_image_bgr(meta["original_path"])
    ocr = store.load_json(image_id, "ocr.json") or store.load_json(image_id, "detection.json") or {}
    bubbles = store.load_json(image_id, "bubbles.json") or {}
    regions = list(ocr.get("regions") or [])
    bubble_map = {region.get("region_id"): region for region in (bubbles.get("matched_regions") or [])}
    for region in regions:
        region.update({k: v for k, v in (bubble_map.get(region.get("region_id")) or {}).items() if k in ("bubble_id", "bubble_type", "region_type")})
        layout_type, semantic_type = classify_region_layout(region)
        region["layout_type"] = layout_type
        region["semantic_type"] = semantic_type

    panels, warnings = detect_panels(image)
    regions, panel_warnings = match_regions_to_panels(regions, panels)
    warnings.extend(panel_warnings)
    previous = store.load_json(image_id, "panels.json") or {}
    raw_overrides = previous.get("region_panel_overrides") or {}
    valid_panels = {panel["panel_id"] for panel in panels}
    overrides = {
        key: value
        for key, value in raw_overrides.items()
        if value is None or value in valid_panels
    }
    regions = _apply_panel_overrides(regions, panels, overrides)
    # Recompute layout after panel association
    for region in regions:
        layout_type, semantic_type = classify_region_layout(region)
        region["layout_type"] = layout_type
        region["semantic_type"] = semantic_type

    vis = _visualize(image, panels, regions)
    write_image(store.output_dir(image_id) / "panels_vis.png", vis)
    elapsed = round((timed() - t0) * 1000, 1)
    result = {
        "image_id": image_id,
        "panels": panels,
        "regions": regions,
        "warnings": warnings,
        "region_panel_overrides": overrides,
        "elapsed_ms": elapsed,
        "visualization_url": store.artifact_url(image_id, "panels_vis.png"),
    }
    store.save_json(image_id, "panels.json", result)
    store.bump_stat("panels", elapsed)
    return result


def _apply_panel_overrides(
    regions: list[dict],
    panels: list[dict],
    overrides: dict[str, str | None],
) -> list[dict]:
    if not overrides:
        return regions
    valid = {panel.get("panel_id") for panel in panels}
    for panel in panels:
        panel["ocr_region_ids"] = []
    for region in regions:
        region_id = str(region.get("region_id") or "")
        if region_id in overrides:
            target = overrides[region_id]
            if target is None:
                region["panel_id"] = None
            elif target in valid:
                region["panel_id"] = target
            # Invalid stale targets keep the automatic association.
    by_id = {panel.get("panel_id"): panel for panel in panels}
    for region in regions:
        panel_id = region.get("panel_id")
        if panel_id in by_id:
            by_id[panel_id]["ocr_region_ids"].append(str(region.get("region_id") or "?"))
    return regions


@router.post("/panels/update")
def panels_update(payload: dict):
    image_id = payload.get("image_id")
    if not image_id:
        raise HTTPException(400, "image_id is required")
    existing = store.load_json(image_id, "panels.json") or {"panels": [], "regions": []}
    changed = False
    if "panels" in payload:
        changed = True
        existing["panels"] = _normalize_panels(payload["panels"], existing.get("panels", []))
        ocr = store.load_json(image_id, "ocr.json") or store.load_json(image_id, "detection.json") or {}
        bubbles = store.load_json(image_id, "bubbles.json") or {}
        regions = list(ocr.get("regions") or [])
        bubble_map = {region.get("region_id"): region for region in (bubbles.get("matched_regions") or [])}
        for region in regions:
            region.update({k: v for k, v in (bubble_map.get(region.get("region_id")) or {}).items() if k in ("bubble_id", "bubble_type", "region_type")})
        regions, warnings = match_regions_to_panels(regions, existing["panels"])
        existing["regions"] = regions
        existing["warnings"] = warnings
    if "region_panel_assignments" in payload:
        changed = True
        overrides = dict(existing.get("region_panel_overrides") or {})
        overrides.update(payload.get("region_panel_assignments") or {})
        existing["region_panel_overrides"] = overrides
        existing["regions"] = _apply_panel_overrides(
            list(existing.get("regions") or []), existing.get("panels", []), overrides
        )
    if changed:
        regions = list(existing.get("regions") or [])
        for region in regions:
            layout_type, semantic_type = classify_region_layout(region)
            region["layout_type"] = layout_type
            region["semantic_type"] = semantic_type
        existing["regions"] = regions
        try:
            meta = store.load_meta(image_id)
        except FileNotFoundError as exc:
            raise HTTPException(404, str(exc)) from exc
        vis = _visualize(read_image_bgr(meta["original_path"]), existing["panels"], regions)
        write_image(store.output_dir(image_id) / "panels_vis.png", vis)
        existing["visualization_url"] = store.artifact_url(image_id, "panels_vis.png")
    store.save_json(image_id, "panels.json", existing)
    return existing
