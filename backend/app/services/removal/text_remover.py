from __future__ import annotations

import math
import time
from typing import Any

import cv2
import numpy as np

from app.services.removal.bubble_text_mask import bubble_text_additions, solid_artwork_mask
from app.services.removal.text_segmentation import letter_mask_and_expansion
from app.utils.geometry import bbox_to_polygon, polygon_area, polygon_to_bbox

SUPPORTED_METHODS = ("telea", "ns", "lama")


def scale_regions_to_image(
    regions: list[dict[str, Any]],
    source_width: int,
    source_height: int,
    target_width: int,
    target_height: int,
) -> list[dict[str, Any]]:
    if min(source_width, source_height, target_width, target_height) <= 0:
        raise ValueError("Image dimensions must be positive.")
    scale_x = target_width / source_width
    scale_y = target_height / source_height
    scaled: list[dict[str, Any]] = []
    for region in regions:
        polygon = region.get("polygon")
        if not polygon and region.get("bbox"):
            polygon = bbox_to_polygon(region["bbox"])
        if not polygon or len(polygon) < 3:
            scaled.append(dict(region))
            continue
        try:
            points = np.asarray(polygon, dtype=np.float64)
        except (TypeError, ValueError):
            scaled.append(dict(region))
            continue
        if points.ndim != 2 or points.shape[1] != 2 or not np.isfinite(points).all():
            scaled.append(dict(region))
            continue
        points[:, 0] = np.clip(points[:, 0] * scale_x, 0, target_width - 1)
        points[:, 1] = np.clip(points[:, 1] * scale_y, 0, target_height - 1)
        output = {**region, "polygon": points.tolist()}
        output["bbox"] = polygon_to_bbox(output["polygon"])
        scaled.append(output)
    return scaled


def _region_polygon(region: dict[str, Any]) -> list[list[float]] | None:
    polygon = region.get("polygon")
    if not polygon and region.get("bbox"):
        polygon = bbox_to_polygon(region["bbox"])
    if not polygon or len(polygon) < 3:
        return None
    points = np.asarray(polygon, dtype=np.float64)
    if points.ndim != 2 or points.shape[1] != 2 or not np.isfinite(points).all():
        return None
    return points.tolist()


def _region_gap(first: list[float], second: list[float]) -> float:
    ax, ay, aw, ah = first
    bx, by, bw, bh = second
    dx = max(0.0, bx - (ax + aw), ax - (bx + bw))
    dy = max(0.0, by - (ay + ah), ay - (by + bh))
    return math.hypot(dx, dy)


def _mask_overlay(image_bgr: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Return an inspectable overlay: removed pixels are tinted red."""
    overlay = image_bgr.copy()
    selected = mask > 0
    if np.any(selected):
        tint = np.zeros_like(overlay)
        tint[selected] = (40, 40, 230)
        overlay[selected] = cv2.addWeighted(
            overlay[selected], 0.45, tint[selected], 0.55, 0
        )
    return overlay


def build_text_mask(
    image_bgr: np.ndarray,
    regions: list[dict[str, Any]],
    expand_px: int = 4,
    adaptive_expansion: bool = True,
    protected_polygons: list[list[list[float]]] | None = None,
    diagnostics: list[dict[str, Any]] | None = None,
    bubbles: list[dict[str, Any]] | None = None,
) -> np.ndarray:
    if image_bgr.ndim != 3 or image_bgr.shape[2] != 3:
        raise ValueError("Expected a three-channel BGR image.")
    if expand_px < 0:
        raise ValueError("expand_px must be non-negative.")
    height, width = image_bgr.shape[:2]
    mask = np.zeros((height, width), dtype=np.uint8)
    valid: list[tuple[dict[str, Any], list[list[float]], list[int]]] = []
    for region in regions:
        if region.get("enabled") is False:
            continue
        polygon = _region_polygon(region)
        if polygon is None:
            if diagnostics is not None:
                diagnostics.append(
                    {"region_id": region.get("region_id"), "status": "invalid_polygon"}
                )
            continue
        bbox = polygon_to_bbox(polygon)
        valid.append((region, polygon, bbox))

    for index, (region, polygon, bbox) in enumerate(valid):
        gap = min(
            (
                _region_gap(bbox, other_bbox)
                for other_index, (_other, _other_polygon, other_bbox) in enumerate(valid)
                if other_index != index
            ),
            default=float("inf"),
        )
        # Adjacent OCR regions are usually the *same* dialogue (for example,
        # one box per vertical Japanese column), so keep a small positive
        # expansion even when boxes touch instead of collapsing it to zero.
        neighbor_cap = (
            min(int(expand_px), max(2, int(gap // 2)))
            if math.isfinite(gap)
            else int(expand_px)
        )
        max_expansion = neighbor_cap if adaptive_expansion else int(expand_px)
        part, effective_expansion = letter_mask_and_expansion(
            image_bgr,
            polygon,
            expand_px=max_expansion,
            adaptive=adaptive_expansion,
        )
        mask = cv2.bitwise_or(mask, part)
        if diagnostics is not None:
            pixels = int(cv2.countNonZero(part))
            region_area = max(1.0, float(polygon_area(polygon)))
            diagnostics.append(
                {
                    "region_id": region.get("region_id"),
                    "status": "processed" if pixels else "no_ink_found",
                    "polygon": polygon,
                    "bbox": bbox,
                    "max_expansion_px": max_expansion,
                    "effective_expansion_px": effective_expansion,
                    "mask_pixels": pixels,
                    "mask_coverage": round(min(1.0, pixels / region_area), 4),
                    "region_area": round(region_area, 1),
                    "neighbor_gap_px": round(gap, 2) if math.isfinite(gap) else None,
                }
            )

    if bubbles:
        # Complete the mask balloon by balloon: lettering that OCR boxes clip or
        # miss (furigana, punctuation, thin strokes, undetected columns).
        additions, bubble_report = bubble_text_additions(
            image_bgr, bubbles, [item[0] for item in valid], expand_px=int(expand_px)
        )
        before = int(cv2.countNonZero(mask))
        mask = cv2.bitwise_or(mask, additions)
        # Drawn figures poking into the balloon are never lettering.
        figure = solid_artwork_mask(
            image_bgr, bubbles, [item[0] for item in valid]
        )
        removed_artwork = int(cv2.countNonZero(cv2.bitwise_and(mask, figure)))
        mask[figure > 0] = 0
        if diagnostics is not None:
            diagnostics.append(
                {
                    "bubble_completion": bubble_report,
                    "ocr_mask_pixels": before,
                    "bubble_added_pixels": int(cv2.countNonZero(mask)) - before,
                    "artwork_pixels_kept_out_of_mask": removed_artwork,
                }
            )

    if protected_polygons:
        protected = np.zeros_like(mask)
        thickness = max(1, min(5, expand_px * 2 + 1))
        for polygon in protected_polygons:
            if not polygon or len(polygon) < 3:
                continue
            points = np.asarray(polygon, dtype=np.float64)
            if points.ndim != 2 or points.shape[1] != 2 or not np.isfinite(points).all():
                continue
            points[:, 0] = np.clip(points[:, 0], 0, width - 1)
            points[:, 1] = np.clip(points[:, 1], 0, height - 1)
            cv2.polylines(
                protected,
                [np.rint(points).astype(np.int32)],
                isClosed=True,
                color=255,
                thickness=thickness,
            )
        # The guard exists to keep the drawn balloon outline.  It must never
        # protect lettering: pixels inside an OCR polygon are always removable,
        # otherwise a jagged or slightly-off outline leaves chunks of text.
        lettering = np.zeros_like(mask)
        for _region, polygon, _bbox in valid:
            cv2.fillPoly(
                lettering, [np.rint(np.asarray(polygon)).astype(np.int32)], 255
            )
        protected[lettering > 0] = 0
        mask[protected > 0] = 0

    return np.where(mask > 0, 255, 0).astype(np.uint8)


def bubble_fill_hints(
    image_bgr: np.ndarray,
    bubbles: list[dict[str, Any]],
    regions: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Per-balloon background colour, measured from the balloon's own paper.

    Text removal otherwise guesses the colour from a thin ring around each
    stroke.  Next to the balloon outline that ring contains black ink, the
    guess fails and the brush smears.  Using the balloon interior (excluding
    lettering and ink) gives the right fill for white, toned and black balloons.
    """
    height, width = image_bgr.shape[:2]
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    lettering = np.zeros((height, width), dtype=np.uint8)
    for region in regions:
        polygon = _region_polygon(region)
        if polygon:
            cv2.fillPoly(lettering, [np.rint(np.asarray(polygon)).astype(np.int32)], 255)
    lettering = cv2.dilate(lettering, np.ones((5, 5), np.uint8))
    hints: list[dict[str, Any]] = []
    for bubble in bubbles:
        kind = bubble.get("kind", bubble.get("bubble_type"))
        polygon = bubble.get("interior_polygon") or bubble.get("polygon")
        if kind not in ("speech_bubble", "narration_box") or not polygon or len(polygon) < 3:
            continue
        points = np.rint(np.asarray(polygon, dtype=np.float64)).astype(np.int32)
        points[:, 0] = np.clip(points[:, 0], 0, width - 1)
        points[:, 1] = np.clip(points[:, 1], 0, height - 1)
        x, y, w, h = cv2.boundingRect(points)
        if w < 6 or h < 6:
            continue
        mask = np.zeros((h, w), dtype=np.uint8)
        cv2.fillPoly(mask, [points - [x, y]], 255)
        mask = cv2.erode(mask, np.ones((7, 7), np.uint8))  # stay off the outline
        gray_roi = gray[y : y + h, x : x + w]
        paper = cv2.bitwise_and(mask, cv2.bitwise_not(lettering[y : y + h, x : x + w]))
        dark_balloon = (bubble.get("polarity") or "light") == "dark"
        if dark_balloon:
            paper[gray_roi > 110] = 0  # white lettering/ink inside a black balloon
        else:
            paper[gray_roi < 120] = 0  # ink and lettering inside a white balloon
        values = gray_roi[paper > 0]
        if values.size < 30:
            continue
        low, high = np.percentile(values, [5, 95])
        if float(high - low) > 40.0:
            continue  # textured interior: let the inpainter handle it
        color = np.median(image_bgr[y : y + h, x : x + w][paper > 0], axis=0).astype(np.uint8)
        hints.append(
            {
                "polygon": points,
                "color": color,
                "area": float(cv2.contourArea(points)),
                "bubble_id": bubble.get("bubble_id"),
            }
        )
    return hints


def remove_text(
    image_bgr: np.ndarray,
    mask: np.ndarray,
    method: str = "telea",
    radius: int = 3,
    diagnostics: list[dict[str, Any]] | None = None,
    fill_hints: list[dict[str, Any]] | None = None,
) -> tuple[np.ndarray, list[str]]:
    if image_bgr.ndim != 3 or image_bgr.shape[2] != 3:
        raise ValueError("Expected a three-channel BGR image.")
    if mask.ndim != 2 or mask.shape != image_bgr.shape[:2]:
        raise ValueError("The mask must be single-channel and match the source image size.")
    if radius < 1:
        raise ValueError("inpaint radius must be positive.")

    warnings: list[str] = []
    requested_method = (method or "telea").lower()
    if requested_method not in SUPPORTED_METHODS:
        raise ValueError(f"Unsupported inpainting method: {requested_method}")
    actual_method = requested_method
    method_status = "used"
    fallback_reason: str | None = None

    binary_mask = np.where(mask > 0, 255, 0).astype(np.uint8)
    mask_pixels = int(cv2.countNonZero(binary_mask))
    if diagnostics is not None:
        diagnostics.append(
            {
                "mask_pixels": mask_pixels,
                "mask_coverage": round(mask_pixels / binary_mask.size, 6),
                "mask_width": int(binary_mask.shape[1]),
                "mask_height": int(binary_mask.shape[0]),
                "mask_channels": 1,
                "mask_dtype": str(binary_mask.dtype),
            }
        )
    if not mask_pixels:
        warnings.append("Mask is empty; returned an unchanged copy of the original.")
        if diagnostics is not None:
            diagnostics.append(
                {
                    "method": actual_method,
                    "requested_method": requested_method,
                    "method_status": method_status,
                    "fallback_reason": fallback_reason,
                    "component_count": 0,
                    "effective_radii": [],
                    "restoration_status": "empty_mask",
                    "validation": {"status": "empty_mask", "warnings": []},
                }
            )
        return image_bgr.copy(), warnings

    if requested_method == "lama":
        try:
            restored = _lama_inpaint(image_bgr, binary_mask)
            validation = _validate_restoration(image_bgr, restored, binary_mask)
            if diagnostics is not None:
                diagnostics.append(
                    {
                        "method": "lama",
                        "requested_method": requested_method,
                        "method_status": "used",
                        "fallback_reason": None,
                        "component_count": 1,
                        "effective_radii": [None],
                        "restoration_status": validation["status"],
                        "validation": validation,
                    }
                )
            if validation["status"] != "clean":
                warnings.extend(validation["warnings"])
            return restored, warnings
        except Exception as exc:  # noqa: BLE001
            actual_method = "telea"
            method_status = "unavailable"
            fallback_reason = str(exc)
            warnings.append(
                "LaMa inpainting is unavailable ("
                f"{exc}). The actual method used was OpenCV Telea."
            )

    flag = cv2.INPAINT_TELEA if actual_method == "telea" else cv2.INPAINT_NS
    output, components, effective_radii = _opencv_inpaint(
        image_bgr, binary_mask, int(radius), flag, fill_hints
    )
    validation = _validate_restoration(image_bgr, output, binary_mask)
    if validation["status"] != "clean":
        warnings.extend(validation["warnings"])
    if diagnostics is not None:
        diagnostics.append(
            {
                "method": actual_method,
                "requested_method": requested_method,
                "method_status": method_status,
                "fallback_reason": fallback_reason,
                "component_count": len(components),
                "effective_radii": effective_radii,
                "components": components,
                "restoration_status": validation["status"],
                "validation": validation,
            }
        )
    return output, warnings


def compare_inpainting_methods(
    image_bgr: np.ndarray,
    mask: np.ndarray,
    radius: int = 3,
) -> tuple[list[dict[str, Any]], dict[str, np.ndarray]]:
    """Run Telea, Navier–Stokes and real LaMa on the same mask.

    LaMa is loaded for real.  When it is not installed the entry is reported
    as unavailable with the actual fallback method, so the UI can never claim
    LaMa was used when it was not.
    """
    results: list[dict[str, Any]] = []
    images: dict[str, np.ndarray] = {}
    for method in SUPPORTED_METHODS:
        diagnostics: list[dict[str, Any]] = []
        started = time.perf_counter()
        try:
            output, warnings = remove_text(
                image_bgr, mask, method=method, radius=radius, diagnostics=diagnostics
            )
        except Exception as exc:  # noqa: BLE001
            results.append(
                {
                    "method": method,
                    "actual_method": None,
                    "available": False,
                    "method_status": "error",
                    "fallback_reason": str(exc),
                    "score": None,
                    "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
                    "warnings": [str(exc)],
                }
            )
            continue
        entry = next((item for item in diagnostics if item.get("method")), {})
        validation = entry.get("validation") or {}
        residual = float(validation.get("residual_ink_fraction", 1.0))
        ghosting = float(validation.get("ghosting_fraction", 1.0))
        actual_method = entry.get("method")
        available = actual_method == method and entry.get("method_status") == "used"
        if method == "lama" and not available:
            score = None
        else:
            score = round(residual * 2.0 + ghosting, 4)
            images[method] = output
        results.append(
            {
                "method": method,
                "actual_method": actual_method,
                "available": available,
                "method_status": entry.get("method_status"),
                "fallback_reason": entry.get("fallback_reason"),
                "restoration_status": entry.get("restoration_status"),
                "residual_ink_fraction": round(residual, 4),
                "ghosting_fraction": round(ghosting, 4),
                "score": score,
                "score_note": "lower is better: residual ink weighted twice plus ghosting",
                "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
                "warnings": warnings,
            }
        )
    return results, images


def _opencv_inpaint(
    image_bgr: np.ndarray,
    binary_mask: np.ndarray,
    radius: int,
    flag: int,
    fill_hints: list[dict[str, Any]] | None = None,
) -> tuple[np.ndarray, list[dict[str, Any]], list[int]]:
    component_count, labels, stats, _ = cv2.connectedComponentsWithStats(
        binary_mask, connectivity=8
    )
    output = image_bgr.copy()
    effective_radii: list[int] = []
    components: list[dict[str, Any]] = []
    height, width = image_bgr.shape[:2]
    for label in range(1, component_count):
        x, y, component_width, component_height, pixels = stats[label].tolist()
        size_cap = max(1, int(math.ceil(min(component_width, component_height) * 0.12)))
        effective_radius = max(1, min(int(radius), size_cap))
        padding = effective_radius * 3 + 4
        x0 = max(0, x - padding)
        y0 = max(0, y - padding)
        x1 = min(width, x + component_width + padding)
        y1 = min(height, y + component_height + padding)
        component_mask = np.where(labels[y0:y1, x0:x1] == label, 255, 0).astype(
            np.uint8
        )
        source_patch = output[y0:y1, x0:x1]
        filled_uniformly = False
        if int(pixels) >= 8:
            gray_patch = cv2.cvtColor(source_patch, cv2.COLOR_BGR2GRAY)
            # Estimate the background from a narrow ring immediately around
            # the stroke, not from the whole patch.  The patch may contain
            # other lettering or artwork, which previously caused a bright
            # fill to be chosen for light text on a dark panel.
            ring = cv2.bitwise_and(
                cv2.dilate(
                    component_mask,
                    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)),
                ),
                cv2.bitwise_not(component_mask),
            )
            ring_pixels = ring > 0
            if int(ring_pixels.sum()) >= 12:
                background_gray = gray_patch[ring_pixels]
                median_gray = float(np.median(background_gray))
                low, high = np.percentile(background_gray, [5, 95])
                spread = float(high - low)
                # Plain white bubbles, black panels and flat toned areas are
                # restored by local background estimation instead of smearing
                # neighbouring lettering with an inpaint brush.
                if spread <= 18.0 and (median_gray >= 205 or median_gray <= 55):
                    fill_color = np.median(
                        source_patch[ring_pixels], axis=0
                    ).astype(np.uint8)
                    source_patch[component_mask > 0] = fill_color
                    filled_uniformly = True
        used_bubble_color = False
        if not filled_uniformly and fill_hints:
            ys, xs = np.nonzero(labels[y : y + component_height, x : x + component_width] == label)
            centre = (float(x + xs.mean()), float(y + ys.mean())) if xs.size else None
            if centre is not None:
                owners = [
                    hint
                    for hint in fill_hints
                    if cv2.pointPolygonTest(hint["polygon"], centre, False) >= 0
                ]
                if owners:
                    owner = min(owners, key=lambda hint: hint["area"])
                    source_patch[component_mask > 0] = owner["color"]
                    filled_uniformly = True
                    used_bubble_color = True
        if not filled_uniformly:
            restored_patch = cv2.inpaint(
                source_patch, component_mask, effective_radius, flag
            )
            source_patch[component_mask > 0] = restored_patch[component_mask > 0]
        effective_radii.append(effective_radius)
        components.append(
            {
                "bbox": [int(x), int(y), int(component_width), int(component_height)],
                "mask_pixels": int(pixels),
                "radius": effective_radius,
                "restoration": (
                    "bubble_background"
                    if used_bubble_color
                    else "local_background" if filled_uniformly else "inpaint"
                ),
            }
        )
    return output, components, effective_radii


def _validate_restoration(
    image_bgr: np.ndarray,
    restored_bgr: np.ndarray,
    mask: np.ndarray,
) -> dict[str, Any]:
    selected = mask > 0
    if not np.any(selected):
        return {"status": "empty_mask", "warnings": []}
    gray_original = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    gray_restored = cv2.cvtColor(restored_bgr, cv2.COLOR_BGR2GRAY)
    ring = cv2.bitwise_and(
        cv2.dilate(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))),
        cv2.bitwise_not(mask),
    )
    ring_values = gray_original[ring > 0]
    background = float(np.median(ring_values)) if ring_values.size else 255.0
    bright_background = background >= 127
    values = gray_restored[selected].astype(np.float32)
    if bright_background:
        residual = float(np.mean(values < 55))
        ghosting = float(np.mean((values >= 55) & (values < 210)))
    else:
        residual = float(np.mean(values > 200))
        ghosting = float(np.mean((values > 45) & (values <= 200)))
    original_dark = float(np.mean(gray_original[selected] < 24))
    restored_dark = float(np.mean(gray_restored[selected] < 24))
    ring_spread = float(np.std(ring_values)) if ring_values.size else 0.0
    status = "clean"
    warnings: list[str] = []
    if residual > 0.015:
        status = "review"
        warnings.append(
            "Restoration validation found residual lettering inside the removed mask; inspect for ghosting."
        )
    elif ghosting > 0.18 and ring_spread < 22:
        status = "review"
        warnings.append(
            "Restoration validation found gray ghosting inside a low-variance background; inspect the restored image."
        )
    return {
        "status": status,
        "background_gray": round(background, 1),
        "residual_ink_fraction": round(residual, 4),
        "ghosting_fraction": round(ghosting, 4),
        "dark_pixel_fraction_before": round(original_dark, 4),
        "dark_pixel_fraction_after": round(restored_dark, 4),
        "dark_pixel_delta": round(restored_dark - original_dark, 4),
        "background_ring_spread": round(ring_spread, 2),
        "warnings": warnings,
    }


def _lama_inpaint(image_bgr: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Optional heavy model. Not loaded unless the package is installed."""
    try:
        from simple_lama_inpainting import SimpleLama  # type: ignore
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError("simple-lama-inpainting is not installed") from exc
    from PIL import Image

    rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)
    lama = SimpleLama()
    result = lama(Image.fromarray(rgb), Image.fromarray(mask))
    arr = np.array(result)
    if arr.shape[:2] != image_bgr.shape[:2]:
        raise ValueError("LaMa returned an image with an unexpected size.")
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
