from __future__ import annotations

import logging
import re
from typing import Any

import cv2
import numpy as np

logger = logging.getLogger(__name__)

# ── CJK and script patterns ──────────────────────────────────────────────
_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]")
_KOR_RE = re.compile(r"[\uac00-\ud7af]")
_LATIN_RE = re.compile(r"[A-Za-z]")
_ANGLE_RE = re.compile(r"[<>\|\/]")  # used for artistic SFX like <bang>
_HYPHEN_RE = re.compile(r"[–—─]")

# ── Heuristic thresholds ─────────────────────────────────────────────────
SFX_PUNCT_RATIO = 0.4  # >40% punctuation → likely SFX
SFX_MIN_CONFIDENCE = 0.3
BRANDING_MIN_AREA_RATIO = 0.15  # >15% of image area → likely branding
BRANDING_ASPECT_MAX = 4.0  # very wide or tall rectangles
BRANDING_REPETITION_COUNT = 3  # same text appears ≥3 times
BRANDING_MIN_CONFIDENCE = 0.5


def _count_scripts(text: str) -> dict[str, int]:
    """Return counts of different script types in *text*."""
    return {
        "cjk": len(_CJK_RE.findall(text)),
        "kor": len(_KOR_RE.findall(text)),
        "latin": sum(1 for ch in text if ch.isascii() and ch.isalpha()),
    }


def _punctuation_ratio(text: str) -> float:
    """Fraction of characters that are common punctuation / symbols."""
    if not text:
        return 0.0
    punct = set("、。，、！？!?.,;:…‥「」『』（）[]【】・ー〜～‑—|/\\")
    punc_chars = sum(1 for ch in text if ch in punct)
    return punc_chars / max(1, len(text))


def _has_latin_majority(text: str) -> bool:
    """True if Latin letters make up the bulk of the text."""
    return bool(_LATIN_RE.search(text)) and _count_scripts(text)["latin"] > len(text) // 2


def _is_single_symbol(text: str) -> bool:
    """True if the text is a single character or very short symbol."""
    return len(text.strip()) <= 2


def _detect_sfx(text: str, confidence: float, language: str) -> bool:
    """Heuristic classification: return True if the region looks like a sound effect."""

    if confidence < SFX_MIN_CONFIDENCE:
        return False

    scripts = _count_scripts(text)
    pct_punct = _punctuation_ratio(text)

    # --- Pure-punctuation / symbol strings ---
    if _is_single_symbol(text) or pct_punct > SFX_PUNCT_RATIO:
        return True

    # --- Latin-heavy short bursts (e.g. "pow", "boom", "zoom") ---
    if _has_latin_majority(text) and len(text) <= 6:
        return True

    # --- Korean-only short bursts (e.g. sound-effect words) ---
    if scripts["kor"] and not scripts["cjk"] and len(text) <= 8:
        return True

    # --- CJK-only very short (single ideograph SFX markers) ---
    if scripts["cjk"] and not scripts["kor"] and not scripts["latin"] and len(text) <= 4:
        return True

    # --- Angle/streak patterns common in SFX (<<<, >>>, |||, etc.) ---
    if _ANGLE_RE.search(text) and len(text) <= 8:
        return True

    return False


def _detect_branding_watermark(
    text: str,
    confidence: float,
    bbox: list[float],
    image_width: int,
    image_height: int,
    prev_texts: list[str] | None = None,
) -> bool:
    """Heuristic classification: return True if the region looks like branding/watermark."""

    if confidence < BRANDING_MIN_CONFIDENCE:
        return False

    area = (bbox[2] - bbox[0]) * (bbox[3] - bbox[1])
    area_ratio = area / max(1, image_width * image_height)

    scripts = _count_scripts(text)

    # --- Very large blocks that cover a significant portion of the image ---
    if area_ratio > BRANDING_MIN_AREA_RATIO:
        return True

    # --- Extremely wide or tall rectangles (typical banner/logos) ---
    w = bbox[2] - bbox[0]
    h = bbox[3] - bbox[1]
    if w > 0 and h > 0 and (max(w, h) / min(w, h) > BRANDING_ASPECT_MAX):
        return True

    # --- Repetition check: same (or very similar) text appears elsewhere ---
    if prev_texts:
        for prev in prev_texts:
            if text.strip() == prev.strip():
                return True
            # fuzzy match: >80% character overlap
            if len(text) > 0 and len(prev) > 0:
                common = sum(1 for a, b in zip(text, prev) if a == b)
                ratio = common / max(len(text), len(prev))
                if ratio > 0.8:
                    return True

    # --- CJK single-character or very short text in large areas ---
    if scripts["cjk"] and not scripts["kor"] and not scripts["latin"] and len(text) <= 3 and area_ratio > 0.05:
        return True

    return False


def classify_region(
    region: dict[str, Any],
    *,
    image_width: int,
    image_height: int,
    prev_texts: list[str] | None = None,
) -> dict[str, Any]:
    """Add a ``region_type`` field to *region* based on visual/textual heuristics.

    Returns the region dict with an added ``region_type`` key one of:
      "dialogue"    – speech bubble / narration text
      "sfx"         – sound effect
      "branding"    – website logo / promotional banner / watermark
      "other"       – miscellaneous text (keep for translation)
    """

    text = (region.get("text") or "").strip()
    confidence = float(region.get("confidence") or 0.0)
    bbox = region.get("bbox") or [0, 0, 0, 0]

    if not text:
        region["region_type"] = "other"
        return region

    # --- Branding / watermark check first (highest priority) ---
    if _detect_branding_watermark(
        text, confidence, bbox, image_width, image_height, prev_texts
    ):
        region["region_type"] = "branding"
        return region

    # --- SFX check ---
    if _detect_sfx(text, confidence, region.get("language") or "ja"):
        region["region_type"] = "sfx"
        return region

    # --- Default: keep for translation ---
    region["region_type"] = "dialogue"
    return region
