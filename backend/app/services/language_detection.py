from __future__ import annotations

import math
import time
from typing import Any

from app.services.ocr_engine import recognize_image

LANGUAGES = ("ja", "ko", "zh", "en")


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
    warnings: list[str] = []

    for language in LANGUAGES:
        try:
            regions = recognize_image(image, language)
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
    return {
        "language": best["language"],
        "relative_confidence": round(relative_confidence, 4),
        "candidates": candidates,
        "warnings": warnings,
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
        "regions": candidate_regions[best["language"]],
    }
