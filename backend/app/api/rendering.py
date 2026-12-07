from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.schemas.rendering import RenderRequest
from app.services.image_composer import compose_final
from app.services.text_renderer import available_fonts
from app.storage.local_storage import store, timed
from app.utils.image_utils import read_image_bgr, write_image

router = APIRouter()


@router.get("/render/fonts")
def fonts():
    return {"fonts": available_fonts()}


@router.post("/render")
def render(req: RenderRequest):
    try:
        meta = store.load_meta(req.image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    translation = store.load_json(req.image_id, "translation.json")
    ocr = store.load_json(req.image_id, "ocr.json")
    bubbles = store.load_json(req.image_id, "bubbles.json")
    panels = store.load_json(req.image_id, "panels.json")
    if not translation or not ocr:
        raise HTTPException(400, "Need OCR + translation results before rendering.")

    target_language = (
        req.target_language
        or (translation or {}).get("target_lang")
        or (translation or {}).get("target_language")
        or "en"
    )
    source_language = (
        req.source_language
        or (translation or {}).get("source_lang")
        or (translation or {}).get("source_language")
        or "ja"
    )

    trans_map = {line["region_id"]: line for line in translation["lines"]}
    bubble_map = {}
    if bubbles:
        for bubble in bubbles.get("bubbles") or []:
            bubble_map[bubble["bubble_id"]] = bubble
    region_bubble = {}
    if bubbles:
        for region in bubbles.get("matched_regions") or []:
            region_bubble[region.get("region_id")] = region.get("bubble_id")

    panel_map = {}
    panel_region_map = {}
    if panels:
        for panel in panels.get("panels") or []:
            panel_map[panel.get("panel_id")] = panel
        for region in panels.get("regions") or []:
            if region.get("region_id"):
                panel_region_map[region["region_id"]] = region

    combined = []
    for region in ocr["regions"]:
        if not region.get("enabled", True):
            continue
        line = trans_map.get(region["region_id"])
        bid = region_bubble.get(region["region_id"])
        bubble = bubble_map.get(bid) if bid else None
        panel_info = panel_region_map.get(region["region_id"], {})
        panel_id = panel_info.get("panel_id")
        panel = panel_map.get(panel_id) if panel_id else None
        interior_bbox = (bubble or {}).get("interior_bbox") or region.get("bbox")
        layout_type = panel_info.get("layout_type")
        semantic_type = panel_info.get("semantic_type")
        if not layout_type:
            if bid:
                btype = (bubble or {}).get("bubble_type") or (bubble or {}).get("kind") or "unknown"
                layout_type = btype
            elif panel_id:
                layout_type = "floating_text"
            else:
                layout_type = "unknown"
        if not semantic_type:
            semantic_type = "unknown"
        combined.append(
            {
                **region,
                "translated_text": (line or {}).get("translated_text")
                or region.get("text")
                or "",
                "bubble_id": bid,
                "panel_id": panel_id,
                "bubble_type": (bubble or {}).get("bubble_type")
                or (bubble or {}).get("kind")
                or ("unknown" if not bid else "unknown"),
                "layout_type": layout_type,
                "semantic_type": semantic_type,
                "bubble_bbox": (bubble or {}).get("bbox"),
                "panel_bbox": (panel or {}).get("bbox"),
                "panel_polygon": (panel or {}).get("polygon"),
                "interior_bbox": interior_bbox,
                "interior_polygon": (bubble or {}).get("interior_polygon"),
                "source_orientation": region.get("orientation") or "auto",
            }
        )

    removed = store.output_dir(req.image_id) / "removed.png"
    if req.use_removed_image and removed.exists():
        image = read_image_bgr(removed)
    else:
        image = read_image_bgr(meta["original_path"])

    options = req.model_dump()
    options["target_language"] = target_language
    options["source_language"] = source_language

    t0 = timed()
    final, region_results, warnings = compose_final(
        image,
        combined,
        options,
    )
    write_image(store.output_dir(req.image_id) / "final.png", final)
    elapsed = round((timed() - t0) * 1000, 1)
    overflow = sum(1 for region in region_results if region.get("overflow"))
    modes = {region["writing_mode"] for region in region_results if region.get("writing_mode")}
    directions = {
        region["text_direction"]
        for region in region_results
        if region.get("text_direction")
    }
    resolved_mode = (
        next(iter(modes)) if len(modes) == 1 else ("mixed" if modes else "horizontal")
    )
    resolved_direction = (
        next(iter(directions))
        if len(directions) == 1
        else ("mixed" if directions else "ltr")
    )
    result = {
        "image_id": req.image_id,
        "final_url": store.artifact_url(req.image_id, "final.png"),
        "preview_url": store.artifact_url(req.image_id, "final.png"),
        "target_language": target_language,
        "source_language": source_language,
        "writing_mode": resolved_mode,
        "text_direction": resolved_direction,
        "overflow_count": overflow,
        "regions": region_results,
        "elapsed_ms": elapsed,
        "warnings": warnings,
        "fonts": available_fonts(),
    }
    store.save_json(req.image_id, "render.json", result)
    store.bump_stat("render", elapsed)
    return result
