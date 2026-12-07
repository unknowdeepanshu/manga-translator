from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

from app.utils.image_utils import bgr_to_pil, pil_to_bgr

try:  # Arabic letter joining (optional but recommended).
    import arabic_reshaper as _arabic_reshaper
except Exception:  # noqa: BLE001
    _arabic_reshaper = None

try:  # Unicode bidi reordering for RTL display.
    from bidi.algorithm import get_display as _bidi_display
except Exception:  # noqa: BLE001
    _bidi_display = None


FONT_CANDIDATES: dict[str, list[str]] = {
    "Arial": [
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/ARIAL.TTF",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ],
    "Arial Bold": [
        "C:/Windows/Fonts/arialbd.ttf",
        "C:/Windows/Fonts/ARIALBD.TTF",
    ],
    "Comic Sans MS": ["C:/Windows/Fonts/comic.ttf", "C:/Windows/Fonts/comicbd.ttf"],
    "Trebuchet MS": ["C:/Windows/Fonts/trebuc.ttf", "C:/Windows/Fonts/trebucbd.ttf"],
    "Tahoma": ["C:/Windows/Fonts/tahoma.ttf", "C:/Windows/Fonts/tahomabd.ttf"],
    "Segoe UI": ["C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/segoeuib.ttf"],
    "Yu Gothic": [
        "C:/Windows/Fonts/YuGothM.ttc",
        "C:/Windows/Fonts/YuGothR.ttc",
        "C:/Windows/Fonts/msgothic.ttc",
    ],
    "Malgun Gothic": ["C:/Windows/Fonts/malgun.ttf", "C:/Windows/Fonts/malgunbd.ttf"],
    "Microsoft YaHei": ["C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/msyhbd.ttc"],
    "Nirmala UI": ["C:/Windows/Fonts/Nirmala.ttc"],
    "DejaVu Sans": [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    ],
}

SCRIPT_FONT_PREFERENCE: dict[str, list[str]] = {
    "japanese": ["Yu Gothic", "Microsoft YaHei", "Segoe UI", "Arial"],
    "chinese": ["Microsoft YaHei", "Yu Gothic", "Segoe UI", "Arial"],
    "korean": ["Malgun Gothic", "Segoe UI", "Arial"],
    "arabic": ["Tahoma", "Segoe UI", "Arial"],
    "hebrew": ["Arial", "Segoe UI", "Tahoma"],
    "devanagari": ["Nirmala UI", "Segoe UI", "Arial"],
    "cyrillic": ["Segoe UI", "Arial", "Tahoma"],
    "latin": ["Arial", "Segoe UI", "Tahoma", "Trebuchet MS", "Comic Sans MS"],
}

CJK_LANGUAGES = {"ja", "zh", "ko"}
RTL_LANGUAGES = {"ar", "fa", "ur", "he", "yi", "dv", "ps", "sd"}
LANGUAGE_SCRIPT = {
    "ja": "japanese",
    "zh": "chinese",
    "ko": "korean",
    "ar": "arabic",
    "fa": "arabic",
    "ur": "arabic",
    "he": "hebrew",
    "yi": "hebrew",
    "hi": "devanagari",
    "mr": "devanagari",
    "ne": "devanagari",
    "ru": "cyrillic",
    "uk": "cyrillic",
    "bg": "cyrillic",
}

_CJK_RE = re.compile(
    r"[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]"
)
_LATIN_RE = re.compile(r"[A-Za-z]")
_WORD_RE = re.compile(r"\S+")


def available_fonts() -> list[str]:
    names = [
        name
        for name, paths in FONT_CANDIDATES.items()
        if any(Path(path).exists() for path in paths)
    ]
    return names or ["default"]


def _normalize_language(language: str | None) -> str:
    key = (language or "en").strip().lower().replace("_", "-")
    if not key or key == "auto":
        return "en"
    return key.split("-")[0]


def detect_script(text: str, language: str | None = None) -> str:
    language = _normalize_language(language)
    if language in LANGUAGE_SCRIPT:
        return LANGUAGE_SCRIPT[language]
    if _CJK_RE.search(text):
        if language == "ko":
            return "korean"
        if language == "zh":
            return "chinese"
        return "japanese" if language not in ("zh", "ko") else LANGUAGE_SCRIPT[language]
    if _LATIN_RE.search(text):
        return "latin"
    return "latin"


def _family_available(family: str) -> bool:
    return any(Path(path).exists() for path in FONT_CANDIDATES.get(family, []))


def resolve_font_family(
    requested: str | None, script: str
) -> tuple[str, str | None]:
    """Pick a family that can actually render the target script.

    An explicit request is honoured when it is compatible with the script, but
    Latin-only families are replaced by a language-appropriate fallback instead
    of silently drawing tofu boxes.
    """
    preferences = SCRIPT_FONT_PREFERENCE.get(script, SCRIPT_FONT_PREFERENCE["latin"])
    requested = requested or preferences[0]
    if requested in FONT_CANDIDATES and _family_available(requested):
        if script == "latin" or requested in preferences:
            return requested, None
        fallback = next(
            (name for name in preferences if _family_available(name)), preferences[0]
        )
        return fallback, (
            f"Font '{requested}' is not appropriate for {script} text; "
            f"used '{fallback}' instead."
        )
    fallback = next(
        (name for name in preferences if _family_available(name)), preferences[0]
    )
    warning = None
    if requested and requested != fallback:
        warning = f"Font '{requested}' is unavailable; used '{fallback}' instead."
    return fallback, warning


def _load_font(family: str, size: int) -> ImageFont.ImageFont:
    paths = list(FONT_CANDIDATES.get(family, []))
    paths.extend(FONT_CANDIDATES["Arial"])
    paths.extend(FONT_CANDIDATES["DejaVu Sans"])
    for path in paths:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size=max(1, int(size)))
            except OSError:
                continue
    return ImageFont.load_default()


def _line_height(font: ImageFont.ImageFont, size: int, spacing: float) -> int:
    try:
        ascent, descent = font.getmetrics()
        natural = int(ascent + descent)
    except Exception:  # noqa: BLE001
        natural = int(size * 1.2)
    return max(1, int(round(max(natural, int(size * 1.1)) * spacing)))


def _word_units(word: str) -> list[str]:
    """Split a word into layout units.

    CJK characters become individual units so they can wrap; everything else
    stays glued together so words are never cut in half.
    """
    units: list[str] = []
    buffer = ""
    for character in word:
        if _CJK_RE.match(character):
            if buffer:
                units.append(buffer)
                buffer = ""
            units.append(character)
        else:
            buffer += character
    if buffer:
        units.append(buffer)
    return units or [word]


def wrap_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.ImageFont,
    max_width: int,
) -> list[str]:
    """Wrap text at word boundaries.

    Words in spaced scripts (English, Arabic, Cyrillic, …) are never split
    unless one word alone is wider than the box.  CJK text has no spaces, so
    it may break between characters.
    """
    max_width = max(1, int(max_width))
    paragraphs = re.split(r"\r\n|\r|\n", text)
    lines: list[str] = []
    for paragraph in paragraphs:
        if not paragraph.strip():
            if not lines:
                lines.append("")
            continue
        current = ""
        for word in _WORD_RE.findall(paragraph):
            for unit_index, unit in enumerate(_word_units(word)):
                separator = " " if current and unit_index == 0 else ""
                trial = current + separator + unit
                if draw.textlength(trial, font=font) <= max_width:
                    current = trial
                    continue
                if current.strip():
                    lines.append(current.rstrip())
                    current = ""
                    separator = ""
                trial = separator + unit
                if draw.textlength(trial, font=font) <= max_width:
                    current = trial
                    continue
                # A single word wider than the balloon stays intact; the
                # overflow warning reports it instead of shredding the word.
                lines.append(unit)
                current = ""
        if current.strip() or not lines:
            lines.append(current.rstrip())
    return lines or [""]


def _wrap_vertical(text: str, max_chars: int) -> list[list[str]]:
    """Return vertical columns, each a list of characters (top to bottom)."""
    max_chars = max(1, int(max_chars))
    columns: list[list[str]] = []
    for paragraph in re.split(r"\r\n|\r|\n", text):
        characters = [character for character in paragraph if not character.isspace()]
        if not characters:
            continue
        for index in range(0, len(characters), max_chars):
            columns.append(characters[index : index + max_chars])
    return columns or [[]]


def _vertical_is_reasonable(text: str) -> bool:
    cjk = len(_CJK_RE.findall(text))
    latin = len(_LATIN_RE.findall(text))
    return cjk > 0 and latin <= max(1, cjk // 2)


def _fit_horizontal(
    draw: ImageDraw.ImageDraw,
    text: str,
    family: str,
    min_size: int,
    max_size: int,
    max_width: int,
    max_height: int,
    spacing: float,
) -> tuple[int, list[str], bool, int, int]:
    min_size = max(1, int(min_size))
    max_size = max(min_size, int(max_size))
    best_lines: list[str] = [text]
    best_height = max_height + 1
    best_width = max_width + 1
    for size in range(max_size, min_size - 1, -1):
        font = _load_font(family, size)
        lines = wrap_text(draw, text, font, max_width)
        line_h = _line_height(font, size, spacing)
        total_height = line_h * len(lines)
        line_width = max(
            (draw.textlength(line, font=font) for line in lines), default=0
        )
        if total_height <= max_height and line_width <= max_width:
            return size, lines, False, total_height, line_width
        best_lines = lines
        best_height = total_height
        best_width = line_width
    return min_size, best_lines, True, best_height, best_width


def _fit_vertical(
    draw: ImageDraw.ImageDraw,
    text: str,
    family: str,
    min_size: int,
    max_size: int,
    max_width: int,
    max_height: int,
    spacing: float,
) -> tuple[int, list[list[str]], bool, int, int]:
    min_size = max(1, int(min_size))
    max_size = max(min_size, int(max_size))
    best_columns: list[list[str]] = [[text]]
    best_width = max_width + 1
    best_height = max_height + 1
    for size in range(max_size, min_size - 1, -1):
        column_width = max(1, int(round(size * 1.12)))
        char_h = _line_height(_load_font(family, size), size, spacing)
        max_chars = max(1, max_height // max(1, char_h))
        columns = _wrap_vertical(text, max_chars)
        total_width = column_width * len(columns)
        total_height = char_h * max(len(column) for column in columns)
        if total_width <= max_width and total_height <= max_height:
            return size, columns, False, total_width, total_height
        best_columns = columns
        best_width = total_width
        best_height = total_height
    return min_size, best_columns, True, best_width, best_height


def _shape_rtl_lines(
    lines: list[str],
    script: str,
    direction: str,
    warnings: list[str],
) -> list[str]:
    if direction != "rtl":
        return lines
    display_lines: list[str] = []
    for line in lines:
        shaped = line
        if script == "arabic" and _arabic_reshaper is not None:
            try:
                shaped = _arabic_reshaper.reshape(shaped)
            except Exception:  # noqa: BLE001
                pass
        if _bidi_display is not None:
            try:
                shaped = _bidi_display(shaped)
            except Exception:  # noqa: BLE001
                pass
        display_lines.append(shaped)
    if script == "arabic" and _arabic_reshaper is None:
        message = (
            "Arabic shaping is unavailable (arabic-reshaper not installed); "
            "letters may render unjoined."
        )
        if message not in warnings:
            warnings.append(message)
    return display_lines


def _clamp_box(
    box: list[int] | tuple[int, ...], width: int, height: int
) -> list[int] | None:
    if not box or len(box) < 4:
        return None
    x, y, w, h = (int(round(float(value))) for value in box[:4])
    x = max(0, min(x, width - 1))
    y = max(0, min(y, height - 1))
    w = max(1, min(w, width - x))
    h = max(1, min(h, height - y))
    return [x, y, w, h]


def _region_bbox(region: dict[str, Any]) -> list[int] | None:
    bbox = region.get("bbox")
    if bbox and len(bbox) >= 4:
        return [int(round(float(value))) for value in bbox[:4]]
    polygon = region.get("polygon")
    if polygon and len(polygon) >= 3:
        xs = [float(point[0]) for point in polygon]
        ys = [float(point[1]) for point in polygon]
        return [
            int(round(min(xs))),
            int(round(min(ys))),
            int(round(max(xs) - min(xs))),
            int(round(max(ys) - min(ys))),
        ]
    return None


def _reading_order(
    regions: list[dict[str, Any]], source_language: str
) -> list[dict[str, Any]]:
    orientations = [str(region.get("orientation") or "").lower() for region in regions]
    vertical_votes = sum(1 for value in orientations if value == "vertical")
    vertical = vertical_votes > len(regions) / 2
    if not orientations or all(not value for value in orientations):
        vertical = _normalize_language(source_language) in {"ja", "zh"}

    def key(region: dict[str, Any]) -> tuple[float, float]:
        bbox = _region_bbox(region) or [0, 0, 0, 0]
        x, y, w, h = bbox
        if vertical:
            # Japanese/Chinese vertical dialogue reads right-to-left, then
            # top-to-bottom inside each column.
            return (-float(x), float(y))
        return (float(y), float(x))

    return sorted(regions, key=key)


def _panel_reading_key(block: dict[str, Any]) -> tuple[float, float, float, float]:
    # Manga reading order: right-to-left, top-to-bottom. Use panel bbox when available.
    panel = block.get("panel_bbox") or []
    if len(panel) >= 4:
        px, py, pw, ph = [float(v) for v in panel[:4]]
        # Row-ish grouping by top, then right-to-left.
        row = round(py / max(40.0, ph * 0.35)) * max(40.0, ph * 0.35)
        return (row, - (px + pw / 2), py, -px)
    box = _region_bbox(block.get("anchor") or {}) or [0, 0, 0, 0]
    x, y, w, h = box
    return (y, -x, y, -x)


def _build_blocks(
    regions: list[dict[str, Any]],
    merge_bubble_regions: bool,
    source_language: str,
) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    by_key: dict[tuple[str, str], dict[str, Any]] = {}
    for index, region in enumerate(regions):
        if region.get("enabled") is False:
            continue
        text = str(
            region.get("translated_text") or region.get("text") or ""
        ).strip()
        if not text:
            continue
        bubble_id = region.get("bubble_id")
        panel_id = region.get("panel_id")
        key = (
            ("bubble", str(bubble_id))
            if merge_bubble_regions and bubble_id
            else ("region", str(region.get("region_id") or index))
        )
        block = by_key.get(key)
        if block is None:
            block = {
                "key": key,
                "bubble_id": bubble_id,
                "panel_id": panel_id,
                "bubble_type": region.get("bubble_type")
                or region.get("region_type")
                or "unknown",
                "layout_type": region.get("layout_type") or ("speech_bubble" if bubble_id else "unknown"),
                "semantic_type": region.get("semantic_type") or "unknown",
                "interior_bbox": region.get("interior_bbox"),
                "interior_polygon": region.get("interior_polygon"),
                "bubble_bbox": region.get("bubble_bbox"),
                "panel_bbox": region.get("panel_bbox"),
                "panel_polygon": region.get("panel_polygon"),
                "regions": [],
                "merged": False,
            }
            by_key[key] = block
            blocks.append(block)
        # Keep first known panel association.
        if not block.get("panel_id") and panel_id:
            block["panel_id"] = panel_id
            block["panel_bbox"] = region.get("panel_bbox")
            block["panel_polygon"] = region.get("panel_polygon")
        block["regions"].append(region)

    for block in blocks:
        ordered = _reading_order(block["regions"], source_language)
        block["regions"] = ordered
        block["region_ids"] = [
            str(region.get("region_id") or "") for region in ordered
        ]
        block["text"] = " ".join(
            str(
                region.get("translated_text") or region.get("text") or ""
            ).strip()
            for region in ordered
        ).strip()
        block["merged"] = len(ordered) > 1
        anchor = ordered[0]
        block["anchor"] = anchor
        block["orientation"] = anchor.get("orientation") or "auto"
        if not block.get("panel_id"):
            block["panel_id"] = anchor.get("panel_id")
            block["panel_bbox"] = anchor.get("panel_bbox")
            block["panel_polygon"] = anchor.get("panel_polygon")
        if block.get("bubble_id"):
            block["layout_type"] = block.get("bubble_type") or block.get("layout_type") or "speech_bubble"
        elif block.get("panel_id"):
            block["layout_type"] = block.get("layout_type") or "floating_text"
    return blocks


def _panel_bounds(block: dict[str, Any], image_width: int, image_height: int) -> list[int] | None:
    panel = _clamp_box(block.get("panel_bbox") or [], image_width, image_height)
    if panel:
        return panel
    polygon = block.get("panel_polygon")
    if polygon and len(polygon) >= 3:
        xs = [float(p[0]) for p in polygon]
        ys = [float(p[1]) for p in polygon]
        return _clamp_box([min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)], image_width, image_height)
    return None


def _clamp_box_to_bounds(box: list[int], bounds: list[int]) -> list[int] | None:
    x, y, w, h = box
    bx, by, bw, bh = bounds
    x = max(bx, x)
    y = max(by, y)
    right = min(bx + bw, x + w)
    bottom = min(by + bh, y + h)
    w = right - x
    h = bottom - y
    if w < 8 or h < 8:
        return None
    return [int(x), int(y), int(w), int(h)]


def _whitespace_score(image_bgr, box: list[int]) -> float:
    # Higher is better: bright, low-variance, low dark-ink coverage.
    import cv2
    import numpy as np

    x, y, w, h = box
    roi = image_bgr[max(0, y): y + h, max(0, x): x + w]
    if roi.size == 0:
        return -1.0
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    bright = float(np.mean(gray)) / 255.0
    dark_fraction = float(np.mean(gray < 70))
    variance = float(np.std(gray)) / 255.0
    return bright - dark_fraction * 1.5 - variance * 0.5


def _panel_based_box(
    block: dict[str, Any],
    original_box: list[int],
    image_bgr,
    image_width: int,
    image_height: int,
) -> tuple[list[int], str]:
    panel = _panel_bounds(block, image_width, image_height)
    if panel is None:
        return original_box, "original_region_based"
    ox, oy, ow, oh = original_box
    px, py, pw, ph = panel
    # Prefer a horizontal readable area near the original text, inside panel.
    desired_w = min(pw - 8, max(ow, int(round(max(ow * 1.4, oh * 1.8))), 80))
    desired_h = min(ph - 8, max(oh, int(round(max(oh, ow * 0.55))), 28))
    desired_w = max(24, desired_w)
    desired_h = max(20, desired_h)

    candidates: list[tuple[str, list[int]]] = []
    # Keep near original location first (never panel center unless original is centered).
    centered_x = max(px + 2, min(px + pw - desired_w - 2, ox + ow // 2 - desired_w // 2))
    candidates.append(("near_original", [centered_x, max(py + 2, oy), desired_w, desired_h]))
    # Above
    candidates.append(("above", [centered_x, oy - desired_h - 6, desired_w, desired_h]))
    # Below
    candidates.append(("below", [centered_x, oy + oh + 6, desired_w, desired_h]))
    # Left side
    candidates.append(("left", [ox - desired_w - 6, max(py + 2, oy), desired_w, desired_h]))
    # Right side
    candidates.append(("right", [ox + ow + 6, max(py + 2, oy), desired_w, desired_h]))
    # Top area of panel but aligned to original x (not center of whole panel)
    candidates.append(("panel_top_aligned", [centered_x, py + 4, desired_w, desired_h]))
    # Bottom aligned
    candidates.append(("panel_bottom_aligned", [centered_x, py + ph - desired_h - 4, desired_w, desired_h]))

    best = None
    for name, cand in candidates:
        clamped = _clamp_box(cand, image_width, image_height)
        if clamped is None:
            continue
        clamped = _clamp_box_to_bounds(clamped, panel)
        if clamped is None:
            continue
        # Must not escape panel and should be reasonably sized.
        if clamped[2] < 24 or clamped[3] < 18:
            continue
        score = _whitespace_score(image_bgr, clamped)
        # Penalize moving far from original text.
        dist = abs((clamped[0] + clamped[2] / 2) - (ox + ow / 2)) + abs((clamped[1] + clamped[3] / 2) - (oy + oh / 2))
        score -= dist / max(image_width + image_height, 1) * 0.25
        # Slight preference for near_original.
        if name == "near_original":
            score += 0.05
        if best is None or score > best[0]:
            best = (score, clamped, name)
    if best is None:
        clamped = _clamp_box_to_bounds(original_box, panel)
        return (clamped or original_box), "original_region_based"
    return best[1], f"panel_based:{best[2]}"


def _placement_box(
    block: dict[str, Any],
    image_bgr,
    image_width: int,
    image_height: int,
    horizontal: bool,
    placement_strategy: str = "auto",
) -> tuple[list[int] | None, str]:
    bubble_interior = (
        _clamp_box(block.get("interior_bbox") or [], image_width, image_height)
        if block.get("bubble_id")
        else None
    )
    anchor = block["anchor"]
    original_box = _clamp_box(_region_bbox(anchor) or [], image_width, image_height)
    if original_box is None:
        return None, "none"

    if placement_strategy == "bubble_based":
        if bubble_interior:
            return bubble_interior, "bubble_based"
        # fall back below

    if placement_strategy == "original_region_based":
        box = original_box
        if horizontal:
            x, y, width, height = box
            if height > width * 1.45:
                desired = min(image_width, max(width, int(round(height * 1.6))))
                x = max(0, min(image_width - desired, x + width // 2 - desired // 2))
                box = [x, y, desired, height]
        return box, "original_region_based"

    if bubble_interior and placement_strategy in ("auto", "bubble_based"):
        return bubble_interior, "bubble_based"

    # panel-based for floating text / no bubble
    if placement_strategy in ("auto", "panel_based"):
        panel = _panel_bounds(block, image_width, image_height)
        if panel is not None and not block.get("bubble_id"):
            return _panel_based_box(block, original_box, image_bgr, image_width, image_height)
        # no bubble but also no panel: use original region fallback
        if not block.get("bubble_id"):
            box = original_box
            if horizontal:
                x, y, width, height = box
                if height > width * 1.45:
                    desired = min(image_width, max(width, int(round(height * 1.6))))
                    x = max(0, min(image_width - desired, x + width // 2 - desired // 2))
                    box = [x, y, desired, height]
            return box, "original_region_based"

    # Fallback
    box = original_box
    if horizontal and block.get("bubble_id") is None:
        x, y, width, height = box
        if height > width * 1.45:
            desired = min(image_width, max(width, int(round(height * 1.6))))
            x = max(0, min(image_width - desired, x + width // 2 - desired // 2))
            box = [x, y, desired, height]
    return box, "original_region_based"



def render_translations(
    image_bgr,
    regions: list[dict[str, Any]],
    options: dict[str, Any],
):
    image = bgr_to_pil(image_bgr).convert("RGBA")
    overlay = Image.new("RGBA", image.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    image_width, image_height = image.size

    target_language = _normalize_language(
        options.get("target_language") or options.get("target_lang")
    )
    source_language = _normalize_language(
        options.get("source_language") or options.get("source_lang")
    )
    requested_family = options.get("font_family")
    min_size = int(options.get("min_font_size") or 10)
    max_size = int(options.get("max_font_size") or 42)
    forced_size = options.get("font_size")
    spacing = float(options.get("line_spacing") or 1.15)
    padding = max(0, int(options.get("padding") or 8))
    align = options.get("align") or "auto"
    valign = options.get("valign") or "middle"
    color = options.get("text_color") or "#111111"
    stroke_color = options.get("stroke_color") or None
    stroke_width = max(0, int(options.get("stroke_width") or 0))
    merge_bubble_regions = bool(options.get("merge_bubble_regions", True))
    placement_strategy = str(options.get("placement_strategy") or "auto").lower()
    if placement_strategy not in ("auto", "bubble_based", "panel_based", "original_region_based"):
        placement_strategy = "auto"


    direction = str(options.get("text_direction") or "auto").lower()
    if direction not in ("ltr", "rtl"):
        direction = "rtl" if target_language in RTL_LANGUAGES else "ltr"
        direction_source = "auto"
    else:
        direction_source = "explicit"

    writing_mode = str(options.get("writing_mode") or "auto").lower()
    if writing_mode not in ("horizontal", "vertical"):
        writing_mode = "horizontal"

    blocks = _build_blocks(regions, merge_bubble_regions, source_language)
    # Sort render blocks by manga panel reading order so floating text and bubbles
    # are processed in a predictable order. Do not mutate OCR IDs.
    blocks.sort(key=_panel_reading_key)
    results: list[dict[str, Any]] = []
    warnings: list[str] = []
    seen_warnings: set[str] = set()

    def add_warning(message: str) -> None:
        if message not in seen_warnings:
            seen_warnings.add(message)
            warnings.append(message)

    for block in blocks:
        text = block["text"]
        if not text:
            continue
        script = detect_script(text, target_language)
        family, family_warning = resolve_font_family(requested_family, script)
        if family_warning:
            add_warning(family_warning)

        mode = writing_mode
        if mode == "vertical" and not _vertical_is_reasonable(text):
            add_warning(
                f"{', '.join(block['region_ids'])} requested vertical writing, "
                "but the text is not CJK; rendered horizontally instead."
            )
            mode = "horizontal"

        box, used_placement = _placement_box(
            block, image_bgr, image_width, image_height, mode == "horizontal", placement_strategy
        )
        if box is None:
            add_warning(
                f"{', '.join(block['region_ids'])} has no usable placement box and was skipped."
            )
            continue

        x, y, width, height = box
        effective_padding = min(padding, max(1, min(width, height) // 5))
        size_cap = int(forced_size) if forced_size else max_size

        def fit(pad: int):
            available_w = max(8, width - 2 * pad)
            available_h = max(8, height - 2 * pad)
            if mode == "vertical":
                size, layout_, overflow_, used_w, used_h = _fit_vertical(
                    draw,
                    text,
                    family,
                    min_size,
                    size_cap,
                    available_w,
                    available_h,
                    spacing,
                )
            else:
                size, layout_, overflow_, used_h, used_w = _fit_horizontal(
                    draw,
                    text,
                    family,
                    min_size,
                    size_cap,
                    available_w,
                    available_h,
                    spacing,
                )
            return size, layout_, overflow_, used_w, used_h, available_w, available_h

        (
            fitted,
            layout,
            overflow,
            used_width,
            used_height,
            max_width,
            max_height,
        ) = fit(effective_padding)
        # A translation that only just overflows can often fit by reclaiming
        # internal padding instead of dropping below the minimum font size.
        if overflow and effective_padding > 1:
            retry_padding = max(1, effective_padding // 3)
            if retry_padding < effective_padding:
                retry = fit(retry_padding)
                if not retry[2]:
                    (
                        fitted,
                        layout,
                        overflow,
                        used_width,
                        used_height,
                        max_width,
                        max_height,
                    ) = retry
                    effective_padding = retry_padding

        if mode == "vertical":
            logical_lines = ["".join(column) for column in layout]
            display_lines = logical_lines
            line_count = len(layout)
        else:
            logical_lines = layout
            display_lines = _shape_rtl_lines(
                logical_lines, script, direction, warnings
            )
            line_count = len(logical_lines)

        font = _load_font(family, fitted)
        effective_align = align
        if effective_align in ("auto", ""):
            effective_align = "right" if direction == "rtl" else "center"
        elif direction == "rtl" and effective_align == "left":
            # In RTL, "left" is the end of the line; keep the requested edge
            # but still draw bidi-ordered text from that edge.
            effective_align = "left"

        if mode == "vertical":
            column_width = max(1, int(round(fitted * 1.12)))
            char_h = _line_height(font, fitted, spacing)
            total_width = column_width * len(layout)
            total_height = char_h * max((len(column) for column in layout), default=1)
            if valign == "top":
                top = y + effective_padding
            elif valign == "bottom":
                top = y + height - effective_padding - total_height
            else:
                top = y + (height - total_height) / 2
            right = x + width - effective_padding
            for column_index, column in enumerate(layout):
                column_right = right - column_index * column_width
                column_left = column_right - column_width
                for char_index, character in enumerate(column):
                    char_width = draw.textlength(character, font=font)
                    tx = column_left + (column_width - char_width) / 2
                    draw.text(
                        (tx, top + char_index * char_h),
                        character,
                        font=font,
                        fill=color,
                        stroke_width=stroke_width if stroke_color else 0,
                        stroke_fill=stroke_color,
                    )
        else:
            line_h = _line_height(font, fitted, spacing)
            total_height = line_h * len(layout)
            if valign == "top":
                top = y + effective_padding
            elif valign == "bottom":
                top = y + height - effective_padding - total_height
            else:
                top = y + (height - total_height) / 2
            for index, line in enumerate(display_lines):
                line_width = draw.textlength(line, font=font)
                if effective_align == "left":
                    tx = x + effective_padding
                elif effective_align == "right":
                    tx = x + width - effective_padding - line_width
                else:
                    tx = x + (width - line_width) / 2
                draw.text(
                    (tx, top + index * line_h),
                    line,
                    font=font,
                    fill=color,
                    stroke_width=stroke_width if stroke_color else 0,
                    stroke_fill=stroke_color,
                )

        region_ids = block["region_ids"]
        result = {
            "region_id": region_ids[0] if region_ids else str(block["key"][1]),
            "region_ids": region_ids,
            "bubble_id": block.get("bubble_id"),
            "panel_id": block.get("panel_id"),
            "bubble_type": block.get("bubble_type"),
            "layout_type": block.get("layout_type") or ("speech_bubble" if block.get("bubble_id") else "unknown"),
            "semantic_type": block.get("semantic_type") or "unknown",
            "placement_strategy": used_placement,
            "text": text,
            "fitted_font_size": fitted,
            "overflow": overflow,
            "lines": logical_lines,
            "line_count": line_count,
            "bbox": [int(value) for value in box],
            "bubble_bbox": block.get("bubble_bbox"),
            "panel_bbox": block.get("panel_bbox"),
            "interior_polygon": block.get("interior_polygon"),
            "font_family": family,
            "script": script,
            "writing_mode": mode,
            "text_direction": direction,
            "direction_source": direction_source,
            "merged_regions": block["merged"],
            "available_height": int(max_height),
            "required_height": int(round(used_height)),
            "available_width": int(max_width),
            "required_width": int(round(used_width)),
            "warnings": [],
        }
        if overflow:
            demands = [
                f"{int(round(used_height))}px height vs {int(max_height)}px available"
            ]
            if used_width > max_width + 0.5:
                demands.insert(
                    0,
                    f"{int(round(used_width))}px line width vs {int(max_width)}px available",
                )
            message = (
                f"{', '.join(region_ids)} does not fit inside its "
                f"{int(width)}x{int(height)}px box at {min_size}px: "
                + ", ".join(demands)
                + "."
            )
            result["warnings"].append(message)
            add_warning(message)
        results.append(result)

    composed = Image.alpha_composite(image, overlay).convert("RGB")
    return pil_to_bgr(composed), results, list(dict.fromkeys(warnings))
