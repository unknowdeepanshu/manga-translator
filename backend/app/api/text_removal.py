from __future__ import annotations

import cv2
import numpy as np
from fastapi import APIRouter, HTTPException

from app.core import concurrency as _concurrency
from app.schemas.text_removal import TextRemovalRequest
from app.services.removal.text_remover import (
    _mask_overlay,
    bubble_fill_hints,
    build_text_mask,
    compare_inpainting_methods,
    remove_text,
    scale_regions_to_image,
)
from app.storage.local_storage import store, timed
from app.utils.image_utils import read_image_bgr, write_image

router = APIRouter()


def text_removal(req: TextRemovalRequest):
    """Text removal under the global sync inpaint slot (see ocr.run_ocr)."""
    with _concurrency.inpaint_sync_slot():
        return _text_removal_impl(req)


@router.post("/text-removal")
def _text_removal_impl(req: TextRemovalRequest):
    try:
        meta = store.load_meta(req.image_id)
    except FileNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    ocr = store.load_json(req.image_id, "ocr.json") or store.load_json(req.image_id, "detection.json")
    if not ocr or not ocr.get("regions"):
        raise HTTPException(400, "Run detection or OCR first so text regions exist.")
    regions = list(ocr["regions"])
    excluded_regions: list[dict] = []
    if req.region_ids is not None:
        allow = set(req.region_ids)
        found = {r.get("region_id") for r in regions if r.get("region_id") in allow}
        missing = allow - found
        if missing:
            raise HTTPException(
                400, f"Unknown text region ID(s): {', '.join(sorted(missing))}"
            )
        for r in regions:
            if r.get("region_id") not in allow:
                excluded_regions.append(
                    {"region_id": r.get("region_id"), "reason": "not_selected"}
                )
        regions = [r for r in regions if r.get("region_id") in allow]
    for r in regions:
        if not r.get("enabled", True):
            excluded_regions.append(
                {
                    "region_id": r.get("region_id"),
                    "reason": "disabled"
                    + (
                        f" ({r.get('region_type')})"
                        if r.get("region_type") not in (None, "", "speech_bubble")
                        else " (no reliable speech-bubble match)"
                    ),
                    "text": (r.get("text") or "")[:20],
                }
            )
    regions = [r for r in regions if r.get("enabled", True)]
    if not regions:
        raise HTTPException(400, "Select at least one enabled text region.")
    t0 = timed()
    image = read_image_bgr(meta["original_path"])
    source_height, source_width = image.shape[:2]
    regions = scale_regions_to_image(
        regions,
        int(ocr.get("image_width") or source_width),
        int(ocr.get("image_height") or source_height),
        source_width,
        source_height,
    )
    bubbles = store.load_json(req.image_id, "bubbles.json") or {}
    protected_polygons = []
    if req.protect_bubble_boundaries:
        protected_polygons = [
            bubble["polygon"]
            for bubble in bubbles.get("bubbles", [])
            if bubble.get("kind", bubble.get("bubble_type"))
            in ("speech_bubble", "narration_box")
            and bubble.get("polygon")
        ]
    fill_hints = bubble_fill_hints(image, bubbles.get("bubbles", []), regions)
    balloons = [
        bubble
        for bubble in bubbles.get("bubbles", [])
        if bubble.get("kind", bubble.get("bubble_type")) in ("speech_bubble", "narration_box")
        and bubble.get("polygon")
    ]
    diagnostics: list[dict] = []
    try:
        ocr_only_mask = build_text_mask(
            image,
            regions,
            expand_px=req.expand_px,
            adaptive_expansion=req.adaptive_expansion,
            protected_polygons=protected_polygons,
        )
        mask = build_text_mask(
            image,
            regions,
            expand_px=req.expand_px,
            adaptive_expansion=req.adaptive_expansion,
            protected_polygons=protected_polygons,
            diagnostics=diagnostics,
            bubbles=balloons,
        )
        restored, warnings = remove_text(
            image,
            mask,
            method=req.method,
            radius=req.inpaint_radius,
            diagnostics=diagnostics,
            fill_hints=fill_hints,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    inpainting = next(
        (item for item in reversed(diagnostics) if item.get("method")),
        {},
    )
    effective_method = inpainting.get("method", req.method)
    mask_stats = next(
        (item for item in diagnostics if "mask_width" in item),
        {},
    )
    if mask.shape != image.shape[:2]:
        warnings.append(
            "The generated mask did not match the source image size; it was resized."
        )
        mask = cv2.resize(mask, (image.shape[1], image.shape[0]), interpolation=cv2.INTER_NEAREST)
    mask_pixels = int(mask_stats.get("mask_pixels", int(mask.astype(bool).sum())))
    if mask_pixels == 0:
        warnings.append("No lettering pixels were selected; the restored image is unchanged.")
    mask_overlay = _mask_overlay(image, mask)
    output_dir = store.output_dir(req.image_id)
    write_image(output_dir / "mask.png", cv2_gray_to_bgr(mask))
    write_image(output_dir / "mask_overlay.png", mask_overlay)
    write_image(output_dir / "removed.png", restored)
    # Debug views: OCR polygons, per-source masks.
    boxes_view = image.copy()
    for region in regions:
        polygon = region.get("polygon")
        if polygon and len(polygon) >= 3:
            cv2.polylines(
                boxes_view,
                [np.rint(np.asarray(polygon)).astype(np.int32)],
                True,
                (0, 200, 255),
                1,
            )
    write_image(output_dir / "ocr_regions.png", boxes_view)
    write_image(output_dir / "mask_ocr_only.png", cv2_gray_to_bgr(ocr_only_mask))
    added_only = cv2.bitwise_and(mask, cv2.bitwise_not(ocr_only_mask))
    write_image(output_dir / "mask_bubble_added.png", cv2_gray_to_bgr(added_only))

    comparison: list[dict] = []
    recommended_method: str | None = None
    if req.compare_methods and mask_pixels:
        comparison, comparison_images = compare_inpainting_methods(
            image, mask, radius=req.inpaint_radius
        )
        for method, comparison_image in comparison_images.items():
            write_image(output_dir / f"removed_{method}.png", comparison_image)
        for item in comparison:
            if item["method"] in comparison_images:
                item["url"] = store.artifact_url(
                    req.image_id, f"removed_{item['method']}.png"
                )
            else:
                item["url"] = None
        scored = [item for item in comparison if item.get("score") is not None]
        if scored:
            recommended_method = min(scored, key=lambda item: item["score"])["method"]

    elapsed = round((timed() - t0) * 1000, 1)
    region_diagnostics = [
        item for item in diagnostics if item.get("region_id") is not None
    ]
    for item in region_diagnostics:
        region_id = item.get("region_id", "?")
        coverage = item.get("mask_coverage")
        region_area = float(item.get("region_area") or 0)
        if item.get("status") == "no_ink_found":
            warnings.append(
                f"{region_id}: no lettering pixels were detected inside the OCR box; "
                "the region was preserved."
            )
        elif coverage is not None and coverage > 0.97 and region_area >= 1500:
            warnings.append(
                f"{region_id}: mask covers almost the entire OCR box "
                f"({int(region_area)}px area). This is usually artwork or a solid "
                "panel; inspect the mask before trusting it."
            )
        elif coverage is not None and coverage < 0.01:
            warnings.append(
                f"{region_id}: mask covers only {coverage * 100:.1f}% of the OCR box; "
                "low-contrast or coloured lettering may remain."
            )
    result = {
        "image_id": req.image_id,
        "method": effective_method,
        "requested_method": req.method,
        "method_status": inpainting.get("method_status", "used"),
        "fallback_reason": inpainting.get("fallback_reason"),
        "restoration_status": inpainting.get("restoration_status"),
        "expand_px": req.expand_px,
        "adaptive_expansion": req.adaptive_expansion,
        "protect_bubble_boundaries": req.protect_bubble_boundaries,
        "mask_polarity": "white_remove_black_preserve",
        "mask_width": int(mask.shape[1]),
        "mask_height": int(mask.shape[0]),
        "mask_pixels": mask_pixels,
        "mask_coverage": round(mask_pixels / max(1, mask.size), 6),
        "compare_methods": req.compare_methods,
        "comparison": comparison,
        "recommended_method": recommended_method,
        "diagnostics": diagnostics,
        "region_diagnostics": region_diagnostics,
        "mask_url": store.artifact_url(req.image_id, "mask.png"),
        "mask_overlay_url": store.artifact_url(req.image_id, "mask_overlay.png"),
        "removed_url": store.artifact_url(req.image_id, "removed.png"),
        "original_url": meta["original_url"],
        "elapsed_ms": elapsed,
        "warnings": warnings,
        "region_count": len(regions),
        "excluded_regions": excluded_regions,
        "bubble_completion": next(
            (d["bubble_completion"] for d in diagnostics if "bubble_completion" in d), []
        ),
        "ocr_mask_pixels": int(ocr_only_mask.astype(bool).sum()),
        "bubble_added_pixels": int(added_only.astype(bool).sum()),
        "debug_urls": {
            "ocr_regions": store.artifact_url(req.image_id, "ocr_regions.png"),
            "mask_ocr_only": store.artifact_url(req.image_id, "mask_ocr_only.png"),
            "mask_bubble_added": store.artifact_url(req.image_id, "mask_bubble_added.png"),
            "mask_final": store.artifact_url(req.image_id, "mask.png"),
            "mask_overlay": store.artifact_url(req.image_id, "mask_overlay.png"),
            "removed": store.artifact_url(req.image_id, "removed.png"),
        },
    }
    store.save_json(req.image_id, "text_removal.json", result)
    store.bump_stat("text_removal", elapsed)
    return result


def cv2_gray_to_bgr(mask):
    import cv2

    return cv2.cvtColor(mask, cv2.COLOR_GRAY2BGR)
