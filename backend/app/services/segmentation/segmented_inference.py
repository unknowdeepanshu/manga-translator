"""Segment-aware wrappers around the existing OCR / text-detection engines.

The only reason this module exists is PaddleOCR's 4000 px input cap.  It does
not implement a second translation pipeline: each segment is passed to the
same :func:`app.services.ocr.ocr_engine.recognize_image` / ``detect_image``
used before, then the results are mapped back to original-page coordinates and
merged by :mod:`app.services.segmentation.image_segments`.

Bubble matching and refinement keep operating in original-page coordinates.
Tall-page text removal now receives local segment crops and reassembles them
with deterministic row ownership; normal-sized images retain the existing
full-page removal path. Translation and text rendering remain separate legacy
services and are not required by the extension's CSS overlay display.
"""

from __future__ import annotations

import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Sequence

import numpy as np

from app import config
from app.services.detection.bubble_detector import detect_bubbles
from app.services.segmentation.image_segments import (
    ImageSegment,
    merge_segment_bubbles,
    merge_segment_regions,
    find_horizontal_gaps,
    plan_vertical_segments,
    regions_intersecting_segment,
    segment_slice,
    segmentation_metadata,
)
from app.services.ocr.ocr_engine import detect_image, recognize_image

logger = logging.getLogger(__name__)

Region = dict[str, Any]


class SegmentationError(RuntimeError):
    """A segment could not be processed; the whole page must fail explicitly."""


def plan_image_segments(
    image_bgr: np.ndarray,
    *,
    max_side: int | None = None,
    overlap: int | None = None,
) -> tuple[list[ImageSegment], list[str]]:
    if not isinstance(image_bgr, np.ndarray) or image_bgr.ndim not in (2, 3):
        raise ValueError("Expected a numpy image array.")
    height, width = image_bgr.shape[:2]
    gaps = find_horizontal_gaps(image_bgr) if config.IMAGE_SEGMENT_GAP_AWARE and height > int(config.MAX_PROCESSING_SIDE if max_side is None else max_side) else []
    segments = plan_vertical_segments(
        width, height, max_side=max_side, overlap=overlap,
        preferred_gaps=gaps,
    )
    limit = int(config.MAX_PROCESSING_SIDE if max_side is None else max_side)
    warnings: list[str] = []
    required_gap_count = max(0, len(segments) - 1)
    boundary_gap_count = sum(
        any(begin <= previous.bottom <= end and begin <= current.y <= end for begin, end in gaps)
        for previous, current in zip(segments, segments[1:])
    )
    if len(segments) > 1 and boundary_gap_count < required_gap_count:
        warnings.append(
            f"Only {boundary_gap_count} of {required_gap_count} internal cut(s) "
            "are inside complete candidate gaps; the remaining cuts use "
            "conservative overlap and may intersect artwork."
        )
    elif len(segments) > 1:
        warnings.append(
            "All internal cuts use detected candidate gaps, but gap detection is "
            "heuristic and does not guarantee the absence of thin marks or flat artwork."
        )
    if width > limit:
        # Vertical crops cannot fix a too-wide image.  Keep the original width
        # (never resize the page) but tell the caller that the detector may
        # downscale each segment horizontally.
        warnings.append(
            f"Image width {width}px exceeds the {limit}px model input limit; "
            "width was preserved and detection inside each segment may be downscaled."
        )
    return segments, warnings


def _guarded_call(
    func: Callable[[np.ndarray], list[Region]],
    image_bgr: np.ndarray,
    segment: ImageSegment,
    stage: str,
) -> list[Region]:
    try:
        crop = segment_slice(image_bgr, segment)
        return func(crop)
    except MemoryError as exc:
        raise SegmentationError(
            f"{stage} ran out of memory on segment {segment.index} "
            f"({segment.width}x{segment.height}); the image was not partially processed."
        ) from exc
    except SegmentationError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise SegmentationError(
            f"{stage} failed on segment {segment.index} "
            f"({segment.width}x{segment.height} at y={segment.y}): {exc}"
        ) from exc


def _run_segments(
    image_bgr: np.ndarray,
    segments: Sequence[ImageSegment],
    func: Callable[[np.ndarray], list[Region]],
    *,
    stage: str,
    concurrency: int | None = None,
) -> list[list[Region]]:
    """Run ``func`` once per segment, preserving deterministic segment order."""

    if not segments:
        raise SegmentationError(f"{stage} received an empty segment plan.")
    workers = max(
        1,
        int(config.IMAGE_SEGMENT_CONCURRENCY if concurrency is None else concurrency),
    )
    if len(segments) == 1 or workers == 1:
        return [
            _guarded_call(func, image_bgr, segment, stage) for segment in segments
        ]

    results: list[list[Region] | None] = [None] * len(segments)
    executor = ThreadPoolExecutor(
        max_workers=min(workers, len(segments)),
        thread_name_prefix="segments",
    )
    try:
        futures = [
            executor.submit(_guarded_call, func, image_bgr, segment, stage)
            for segment in segments
        ]
        for index, future in enumerate(futures):
            try:
                results[index] = future.result()
            except BaseException:
                # Never return a half-page: cancel pending work and propagate.
                for pending in futures:
                    pending.cancel()
                raise
    finally:
        executor.shutdown(wait=True, cancel_futures=True)
    if any(result is None for result in results):
        raise SegmentationError(f"{stage} did not return a result for every segment.")
    return [result or [] for result in results]


def _merge_metadata(
    segments: Sequence[ImageSegment],
    *,
    width: int,
    height: int,
    merge_report: dict[str, Any],
    warnings: Sequence[str],
) -> dict[str, Any]:
    metadata = segmentation_metadata(segments, width=width, height=height)
    if (
        metadata.get("boundary_mode") == "non_overlapping"
        and any("candidate gaps" in warning for warning in warnings)
    ):
        metadata["boundary_mode"] = "non_overlapping_gap_chain"
    metadata["merge"] = dict(merge_report)
    metadata["warnings"] = list(warnings)
    return metadata


def recognize_image_segmented(
    image_bgr: np.ndarray,
    lang: str | None,
    *,
    max_side: int | None = None,
    overlap: int | None = None,
    concurrency: int | None = None,
    recognizer: Callable[[np.ndarray, str | None], list[Region]] | None = None,
) -> tuple[list[Region], dict[str, Any]]:
    """Recognise text on tall images without letting Paddle shrink the page."""

    recognizer = recognizer or recognize_image
    segments, warnings = plan_image_segments(
        image_bgr, max_side=max_side, overlap=overlap
    )
    height, width = image_bgr.shape[:2]
    if len(segments) == 1:
        try:
            regions = recognizer(image_bgr, lang)
        except MemoryError as exc:
            raise SegmentationError(
                "OCR ran out of memory; the image was not partially processed."
            ) from exc
        report = {
            "segment_count": 1,
            "source_region_count": len(regions),
            "merged_region_count": len(regions),
            "duplicates_removed": 0,
            "stitched_regions": 0,
        }
        metadata = _merge_metadata(
            segments,
            width=width,
            height=height,
            merge_report=report,
            warnings=warnings,
        )
        return regions, metadata

    per_segment = _run_segments(
        image_bgr,
        segments,
        lambda crop: recognizer(crop, lang),
        stage="OCR",
        concurrency=concurrency,
    )
    merged, merge_report = merge_segment_regions(
        per_segment,
        segments,
        image_width=width,
        image_height=height,
        id_prefix="ocr",
        overlap=overlap,
    )
    if not merged and any(per_segment):
        raise SegmentationError(
            "Segment OCR produced regions that could not be merged into page coordinates."
        )
    logger.info(
        "OCR segmented page %sx%s into %s parts: %s raw regions -> %s merged",
        width,
        height,
        len(segments),
        merge_report.get("source_region_count"),
        len(merged),
    )
    return merged, _merge_metadata(
        segments,
        width=width,
        height=height,
        merge_report=merge_report,
        warnings=warnings,
    )


def detect_image_segmented(
    image_bgr: np.ndarray,
    *,
    max_side: int | None = None,
    overlap: int | None = None,
    concurrency: int | None = None,
    detector: Callable[[np.ndarray], list[Region]] | None = None,
) -> tuple[list[Region], dict[str, Any]]:
    """Segment-aware text detection, returning analysis regions."""

    detector = detector or detect_image
    segments, warnings = plan_image_segments(
        image_bgr, max_side=max_side, overlap=overlap
    )
    height, width = image_bgr.shape[:2]
    if len(segments) == 1:
        try:
            regions = detector(image_bgr)
        except MemoryError as exc:
            raise SegmentationError(
                "Text detection ran out of memory; the image was not partially processed."
            ) from exc
        report = {
            "segment_count": 1,
            "source_region_count": len(regions),
            "merged_region_count": len(regions),
            "duplicates_removed": 0,
            "stitched_regions": 0,
        }
        return regions, _merge_metadata(
            segments,
            width=width,
            height=height,
            merge_report=report,
            warnings=warnings,
        )

    per_segment = _run_segments(
        image_bgr,
        segments,
        detector,
        stage="Text detection",
        concurrency=concurrency,
    )
    merged, merge_report = merge_segment_regions(
        per_segment,
        segments,
        image_width=width,
        image_height=height,
        id_prefix="det",
        overlap=overlap,
    )
    if not merged and any(per_segment):
        raise SegmentationError(
            "Segment text detection produced regions that could not be merged into page coordinates."
        )
    return merged, _merge_metadata(
        segments,
        width=width,
        height=height,
        merge_report=merge_report,
        warnings=warnings,
    )


def detect_bubbles_segmented(
    image_bgr: np.ndarray,
    text_regions: list[Region] | None = None,
    *,
    speech_bubbles_only: bool = False,
    panels: list[list[int]] | None = None,
    diagnostics: dict[str, Any] | None = None,
    max_side: int | None = None,
    overlap: int | None = None,
    detector: Callable[..., tuple[list[Region], list[str]]] | None = None,
    debug_callback: Callable[[str, np.ndarray], None] | None = None,
) -> tuple[list[Region], list[str]]:
    """Detect bubbles on tall pages by tiling, then merge in page coordinates.

    The whole point is scale: bubble geometry thresholds are relative to the
    page area, so a 900x20000 webtoon would reject normal-sized balloons on the
    full page.  Each overlapping segment is passed to the *existing*
    :func:`app.services.detection.bubble_detector.detect_bubbles`; results are offset and
    de-duplicated by :func:`merge_segment_bubbles`.  Nothing downstream changes
    because every bubble is returned in original-page coordinates.
    """

    detector = detector or detect_bubbles

    def call_detector(
        image: np.ndarray,
        regions: list[Region] | None,
        local_diagnostics: dict[str, Any] | None = None,
        panel_hint: list[list[int]] | None = None,
        debug: Callable[[str, np.ndarray], None] | None = None,
    ) -> tuple[list[Region], list[str]]:
        # The default engine understands the full options; an injected
        # detector (tests, alternate engine) keeps the historical two-argument
        # contract used by /ocr.
        if detector is detect_bubbles:
            return detect_bubbles(
                image,
                regions,
                diagnostics=local_diagnostics,
                debug_callback=debug,
                speech_bubbles_only=speech_bubbles_only,
                panels=panel_hint,
            )
        return detector(image, regions)

    segments, warnings = plan_image_segments(
        image_bgr, max_side=max_side, overlap=overlap
    )
    height, width = image_bgr.shape[:2]
    if len(segments) == 1:
        bubbles, segment_warnings = call_detector(
            image_bgr, text_regions, diagnostics, panels, debug_callback
        )
        warnings.extend(segment_warnings)
        if diagnostics is not None:
            diagnostics["segmentation"] = _merge_metadata(
                segments,
                width=width,
                height=height,
                merge_report={
                    "segment_count": 1,
                    "source_bubble_count": len(bubbles),
                    "merged_bubble_count": len(bubbles),
                    "duplicates_removed": 0,
                    "stitched_bubbles": 0,
                },
                warnings=warnings,
            )
        return bubbles, list(dict.fromkeys(warnings))

    per_segment_bubbles: list[list[Region]] = []
    segment_diagnostics: list[dict[str, Any]] = []
    for segment in segments:
        crop = segment_slice(image_bgr, segment)
        local_regions = regions_intersecting_segment(text_regions or [], segment)
        local_diagnostics: dict[str, Any] = {}
        segment_bubbles, segment_warnings = call_detector(
            crop, local_regions, local_diagnostics
        )
        per_segment_bubbles.append(segment_bubbles)
        segment_diagnostics.append(
            {
                "index": segment.index,
                "y": segment.y,
                "height": segment.height,
                "bubble_count": len(segment_bubbles),
                "final_bubble_count": local_diagnostics.get("final_bubble_count"),
            }
        )
        warnings.extend(segment_warnings)

    merged, report = merge_segment_bubbles(
        per_segment_bubbles,
        segments,
        image_width=width,
        image_height=height,
        overlap=overlap,
    )
    if not merged and any(per_segment_bubbles):
        raise SegmentationError(
            "Segment bubble detection produced shapes that could not be merged "
            "into page coordinates."
        )
    if diagnostics is not None:
        diagnostics["segmentation"] = _merge_metadata(
            segments,
            width=width,
            height=height,
            merge_report=report,
            warnings=warnings,
        )
        diagnostics["segment_diagnostics"] = segment_diagnostics
    logger.info(
        "Bubble segmentation on %sx%s page: %s segments, %s raw -> %s bubbles",
        width,
        height,
        len(segments),
        report.get("source_bubble_count"),
        len(merged),
    )
    return merged, list(dict.fromkeys(warnings))
