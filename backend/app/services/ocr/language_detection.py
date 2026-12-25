from __future__ import annotations

import math
import time
from typing import Any

from app.services.segmentation.image_segments import (
    ImageSegment,
    language_probe_segments,
    merge_segment_regions,
    plan_vertical_segments,
    segment_slice,
    segmentation_metadata,
)
from app.services.ocr.ocr_engine import recognize_image

LANGUAGES = ("ja", "ko", "zh", "en")


def _language_probes(
    image: Any,
) -> tuple[list[Any], list[ImageSegment] | None, bool]:
    """Return representative crops and whether they cover the whole page.

    Running four OCR models on every segment of a 16000 px webtoon is far too
    expensive.  The first, middle and last segments normally contain enough
    dialogue to identify the script; when the page fits in one model input,
    the crop is the full image and the recognised regions are complete.
    """

    shape = getattr(image, "shape", None)
    if not shape or len(shape) < 2:
        return [image], None, True
    height, width = int(shape[0]), int(shape[1])
    if width <= 0 or height <= 0:
        return [image], None, True
    segments = plan_vertical_segments(width, height)
    if len(segments) <= 1:
        return [image], segments, True
    probes = language_probe_segments(segments, max_probes=3)
    return [segment_slice(image, segment) for segment in probes], segments, (
        len(probes) == len(segments)
    )


def _script_counts(text: str) -> dict[str, int]:
    counts = {"kana": 0, "hangul": 0, "han": 0, "latin": 0}
    for char in text:
        code = ord(char)
        if 0x3040 <= code <= 0x30FF or 0x31F0 <= code <= 0x31FF:
            counts["kana"] += 1
        elif (
            0x1100 <= code <= 0x11FF
            or 0x3130 <= code <= 0x318F
            or 0xAC00 <= code <= 0xD7AF
        ):
            counts["hangul"] += 1
        elif (
            0x3400 <= code <= 0x4DBF
            or 0x4E00 <= code <= 0x9FFF
            or 0x20000 <= code <= 0x2A6DF
        ):
            counts["han"] += 1
        elif char.isalpha() and char.isascii():
            counts["latin"] += 1
    return counts


def _candidate_score(
    language: str, regions: list[dict[str, Any]]
) -> tuple[float, int, float]:
    text = "".join(str(region.get("text") or "") for region in regions)
    counts = _script_counts(text)
    character_count = sum(counts.values())
    if not character_count:
        return 0.0, 0, 0.0

    confidence_values = [
        max(0.0, min(1.0, float(region.get("confidence") or 0.0)))
        for region in regions
        if str(region.get("text") or "").strip()
    ]
    mean_confidence = (
        sum(confidence_values) / len(confidence_values) if confidence_values else 0.0
    )
    script_evidence = {
        "ja": counts["kana"] + counts["han"],
        "ko": counts["hangul"],
        "zh": counts["han"],
        "en": counts["latin"],
    }[language]
    script_ratio = script_evidence / character_count
    length_factor = min(1.0, math.log1p(character_count) / math.log(13))
    score = mean_confidence * length_factor * (0.2 + script_ratio)
    if language == "ja" and counts["kana"]:
        score *= 1.25
    if language == "ko" and counts["hangul"]:
        score *= 1.25
    return score, character_count, mean_confidence


def detect_image_language(image: Any) -> dict[str, Any]:
    started = time.perf_counter()
    candidates: list[dict[str, Any]] = []
    candidate_regions: dict[str, list[dict[str, Any]]] = {}
    candidate_segments: dict[str, list[list[dict[str, Any]]]] = {}
    warnings: list[str] = []
    probes, segments, complete = _language_probes(image)

    for language in LANGUAGES:
        try:
            regions: list[dict[str, Any]] = []
            per_probe: list[list[dict[str, Any]]] = []
            for probe in probes:
                probe_regions = recognize_image(probe, language)
                per_probe.append(probe_regions)
                regions.extend(probe_regions)
        except Exception as exc:  # noqa: BLE001
            warnings.append(f"{language} OCR candidate failed: {exc}")
            continue
        score, character_count, mean_confidence = _candidate_score(language, regions)
        candidates.append(
            {
                "language": language,
                "score": round(score, 4),
                "recognized_characters": character_count,
                "mean_ocr_confidence": round(mean_confidence, 4),
            }
        )
        candidate_regions[language] = regions
        candidate_segments[language] = per_probe

    candidates.sort(key=lambda candidate: candidate["score"], reverse=True)
    if not candidates:
        raise RuntimeError("All OCR language candidates failed.")
    if candidates[0]["score"] <= 0:
        raise ValueError("No readable text found; select the source language manually.")

    best = candidates[0]
    second_score = candidates[1]["score"] if len(candidates) > 1 else 0.0
    relative_confidence = (
        best["score"] / (best["score"] + second_score)
        if best["score"] + second_score
        else 0.0
    )
    if relative_confidence < 0.6:
        warnings.append(
            "Language candidates are close; review the detected language or select it manually."
        )
    merged_regions = candidate_regions[best["language"]]
    merge_report = None
    if segments is not None and len(segments) > 1 and complete:
        # Every segment was probed, so the regions can be merged into page
        # coordinates and reused by OCR instead of running the model twice.
        height, width = int(image.shape[0]), int(image.shape[1])
        merged_regions, merge_report = merge_segment_regions(
            candidate_segments[best["language"]],
            segments,
            image_width=width,
            image_height=height,
            id_prefix="ocr",
        )
        if not merged_regions and candidate_regions[best["language"]]:
            complete = False
            merged_regions = candidate_regions[best["language"]]

    segmentation = None
    if segments is not None:
        height, width = int(image.shape[0]), int(image.shape[1])
        segmentation = segmentation_metadata(segments, width=width, height=height)
        probed = [0]
        if len(segments) > 1:
            probed = [
                segment.index
                for segment in language_probe_segments(segments, max_probes=3)
            ]
        segmentation["segments_probed"] = probed
        segmentation["regions_complete"] = complete
        if merge_report is not None:
            segmentation["merge"] = merge_report
    return {
        "language": best["language"],
        "relative_confidence": round(relative_confidence, 4),
        "candidates": candidates,
        "warnings": warnings,
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
        "regions": merged_regions,
        "regions_complete": complete,
        "segmentation": segmentation,
    }
