"""Shared region selection policy for translation and text removal.

Decides, per OCR region, whether the region is eligible for:

* translation (a translated overlay is rendered over it), and
* text removal (its lettering is inpainted from the cleaned image).

The decision is based on the backend region classification
(``region_type``) plus OCR/bubble evidence, and can be overridden by an
explicit user selection.  OCR recognition confidence is deliberately NOT
confused with classification confidence: a confidently-recognized sound
effect is still a sound effect.

Default policy
--------------
* ``speech_bubble``   : eligible for both (ordinary dialogue).
* ``narration_box``   : eligible for both (captions, internal monologue).
* ``floating_text``   : eligible only when confidently identified as
                        meaningful readable text (signs, labels, readable
                        standalone dialogue).  Ambiguous text is excluded.
* ``sound_effect``    : excluded by default (decorative lettering is kept).
* ``unknown``         : excluded by default (preserved for manual review).
* ``page_number``     : excluded by default.
* ``watermark`` / ``logo`` : excluded by default.

An explicit user selection (``user_selected=True``) overrides the default
for every type, including sound effects.
"""

from __future__ import annotations

import re
from typing import Any

# Region types recognized by the pipeline (aliases are normalized upstream
# by region_normalization.normalize_region_type, but this module is robust
# to raw values too).
REMOVABLE_TYPES = {"speech_bubble", "narration_box"}
TRANSLATABLE_TYPES = {"speech_bubble", "narration_box"}
# Types that are never removed / translated unless the user selects them.
PROTECTED_TYPES = {"sound_effect", "unknown", "page_number", "watermark", "logo"}

# A floating text region is treated as confidently readable when its OCR
# confidence is at least this high AND the text carries semantic content
# (CJK/Latin/digits or at least readable punctuation), not just a symbol.
_FLOATING_MIN_CONFIDENCE = 0.60

_HAS_LETTER = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7afA-Za-z0-9]")
_PUNCT_ONLY = re.compile(r"^[\W_]+$")


def _ocr_confidence(region: dict[str, Any]) -> float:
    try:
        return float(region.get("confidence") or 0.0)
    except (TypeError, ValueError):
        return 0.0


def _has_semantic_content(text: str) -> bool:
    if not text:
        return False
    compact = re.sub(r"\s+", "", text)
    if not compact:
        return False
    if _PUNCT_ONLY.match(compact) and len(compact) <= 2:
        return False
    return bool(_HAS_LETTER.search(compact))


def classify_region(
    region: dict[str, Any],
    page_width: int = 0,
    page_height: int = 0,
    bubbles: list[dict[str, Any]] | None = None,
    *,
    user_selected: bool = False,
) -> dict[str, Any]:
    """Return the classification and eligibility for one region.

    The returned dict is additive: callers merge it onto the region record
    without touching existing fields such as ``enabled``.
    """
    region_id = region.get("region_id")
    region_type = str(
        region.get("region_type") or region.get("bubble_type") or "unknown"
    ).strip().lower()
    text = (region.get("text") or region.get("original_text") or "").strip()
    ocr_conf = _ocr_confidence(region)

    bubble_id = region.get("bubble_id")
    bubble_confirmed = bool(bubble_id)
    if bubbles is not None and bubble_id:
        bubble_confirmed = any(
            str(b.get("bubble_id") or b.get("id")) == str(bubble_id) for b in bubbles
        )

    confidence = ocr_conf
    reasons: list[str] = []

    if bubble_confirmed:
        confidence = min(1.0, confidence + 0.15)
        reasons.append("bubble_enclosed")
    if _has_semantic_content(text):
        confidence = min(1.0, max(confidence, 0.5))
    else:
        confidence *= 0.5
        reasons.append("low_readability")
    if ocr_conf < 0.40:
        reasons.append("low_ocr_confidence")

    confidence = round(max(0.0, min(1.0, confidence)), 4)

    if user_selected:
        removal_eligible = True
        translation_eligible = True
        reason = "user_selected"
    elif region_type in REMOVABLE_TYPES:
        removal_eligible = True
        translation_eligible = True
        reason = "default_policy"
    elif region_type == "floating_text":
        # Readable floating text (signs, labels, captions) is eligible only
        # when confidently identified; ambiguous fragments are preserved.
        confident = confidence >= _FLOATING_MIN_CONFIDENCE and _has_semantic_content(text)
        removal_eligible = confident
        translation_eligible = confident
        reason = "confident_readable_text" if confident else "ambiguous_floating_text"
    else:
        # sound_effect, unknown, page_number, watermark, logo: preserved.
        removal_eligible = False
        translation_eligible = False
        reason = "protected_by_default"

    return {
        "region_id": region_id,
        "region_type": region_type,
        "classification_confidence": confidence,
        "classification_reason": reason,
        "removal_eligible": removal_eligible,
        "translation_eligible": translation_eligible,
        "ocr_confidence": round(ocr_conf, 4),
        "bubble_confirmed": bubble_confirmed,
    }


def filter_for_removal(
    regions: list[dict[str, Any]],
    page_width: int = 0,
    page_height: int = 0,
    bubbles: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Split regions into removal-eligible and excluded.

    ``excluded`` entries carry a ``removal_excluded_reason`` field.  Regions
    that are not ``enabled`` are excluded with reason ``disabled`` and are
    not classified (they keep whatever the pipeline already assigned).
    """
    eligible: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    for region in regions:
        if region.get("enabled") is False:
            excluded.append(
                {
                    **region,
                    "removal_excluded_reason": "disabled",
                    "removal_eligible": False,
                }
            )
            continue
        classification = classify_region(
            region, page_width, page_height, bubbles,
            user_selected=bool(region.get("user_selected")),
        )
        region.update(classification)
        if classification["removal_eligible"]:
            eligible.append(region)
        else:
            excluded.append(
                {
                    **region,
                    "removal_excluded_reason": classification["classification_reason"],
                }
            )
    return eligible, excluded


def filter_for_translation(
    regions: list[dict[str, Any]],
    page_width: int = 0,
    page_height: int = 0,
    bubbles: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Split regions into translation-eligible and excluded.

    Translation eligibility follows the same classification as removal so
    that a region's original text is never removed without a translated
    overlay being handled consistently.
    """
    eligible: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    for region in regions:
        if region.get("enabled") is False:
            excluded.append(
                {
                    **region,
                    "translation_excluded_reason": "disabled",
                    "translation_eligible": False,
                }
            )
            continue
        classification = classify_region(
            region, page_width, page_height, bubbles,
            user_selected=bool(region.get("user_selected")),
        )
        region.update(classification)
        if classification["translation_eligible"]:
            eligible.append(region)
        else:
            excluded.append(
                {
                    **region,
                    "translation_excluded_reason": classification["classification_reason"],
                }
            )
    return eligible, excluded
