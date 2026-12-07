from __future__ import annotations

import numpy as np
from PIL import Image, ImageDraw

from app.services.text_renderer import (
    _load_font,
    available_fonts,
    detect_script,
    render_translations,
    resolve_font_family,
    wrap_text,
)


def _blank_page(width: int = 520, height: int = 360):
    return np.full((height, width, 3), 255, dtype=np.uint8)


def _region(
    region_id: str,
    text: str,
    bbox: list[int],
    *,
    bubble_id: str | None = None,
    interior_bbox: list[int] | None = None,
    orientation: str = "horizontal",
):
    return {
        "region_id": region_id,
        "translated_text": text,
        "bbox": bbox,
        "polygon": [
            [bbox[0], bbox[1]],
            [bbox[0] + bbox[2], bbox[1]],
            [bbox[0] + bbox[2], bbox[1] + bbox[3]],
            [bbox[0], bbox[1] + bbox[3]],
        ],
        "bubble_id": bubble_id,
        "bubble_type": "speech_bubble" if bubble_id else "unknown",
        "interior_bbox": interior_bbox or bbox,
        "orientation": orientation,
    }


def test_english_does_not_inherit_vertical_ocr_columns():
    regions = [
        _region(
            "right",
            "Can you protect it?",
            [300, 60, 26, 140],
            bubble_id="bub_001",
            interior_bbox=[170, 55, 260, 170],
            orientation="vertical",
        ),
        _region(
            "left",
            "The future",
            [350, 60, 24, 120],
            bubble_id="bub_001",
            interior_bbox=[170, 55, 260, 170],
            orientation="vertical",
        ),
    ]

    final, results, warnings = render_translations(
        _blank_page(), regions, {"target_language": "en", "writing_mode": "auto"}
    )

    assert final.shape == (360, 520, 3)
    assert len(results) == 1  # one merged text block per bubble
    block = results[0]
    assert block["writing_mode"] == "horizontal"
    assert block["merged_regions"] is True
    assert block["text"].startswith("The future")  # right-to-left bubble order
    assert block["text"].endswith("Can you protect it?")
    assert all(len(line.strip()) > 1 for line in block["lines"] if line.strip())
    assert not warnings or all("vertical" not in warning for warning in warnings)


def test_word_wrap_keeps_english_words_intact():
    image = Image.new("RGB", (200, 100), "white")
    draw = ImageDraw.Draw(image)
    font = _load_font("Arial", 20)
    width = max(
        int(draw.textlength("hello", font=font)),
        int(draw.textlength("world", font=font)),
    ) + 2
    assert draw.textlength("hello world", font=font) > width

    lines = wrap_text(draw, "hello world", font, width)

    assert lines == ["hello", "world"]
    assert all("hel" != line for line in lines)


def test_word_wrap_keeps_arabic_words_intact():
    image = Image.new("RGB", (200, 100), "white")
    draw = ImageDraw.Draw(image)
    font = _load_font("Tahoma", 20)
    text = "مرحبا بالعالم الجميل"
    single = max(
        int(draw.textlength(word, font=font)) for word in text.split()
    )
    width = single + int(draw.textlength(" ", font=font)) + 2
    assert draw.textlength(text, font=font) > width

    lines = wrap_text(draw, text, font, width)

    assert all(set(line.split()) <= set(text.split()) for line in lines)
    assert len(lines) > 1
    assert "".join(line.replace(" ", "") for line in lines) == text.replace(" ", "")


def test_unmatched_vertical_region_gets_readable_horizontal_box():
    regions = [
        _region("sfx", "Boom", [100, 20, 20, 160], orientation="vertical")
    ]

    _final, results, _warnings = render_translations(
        _blank_page(300, 260), regions, {"target_language": "en"}
    )

    block = results[0]
    assert block["writing_mode"] == "horizontal"
    assert block["bbox"][2] > block["bbox"][3]
    assert block["lines"] == ["Boom"]


def test_rtl_target_sets_direction_and_uses_shaping():
    regions = [
        _region(
            "speech",
            "مرحبا بالعالم",
            [40, 40, 220, 90],
            bubble_id="bub_rtl",
            interior_bbox=[35, 35, 230, 100],
        )
    ]

    _final, results, warnings = render_translations(
        _blank_page(), regions, {"target_language": "ar", "text_direction": "auto"}
    )

    assert results[0]["text_direction"] == "rtl"
    assert results[0]["script"] == "arabic"
    assert not any("shaping is unavailable" in warning for warning in warnings)


def test_japanese_target_replaces_latin_only_font():
    family, warning = resolve_font_family("Comic Sans MS", "japanese")

    assert family != "Comic Sans MS"
    assert warning


def test_overflow_is_reported_with_region_id():
    regions = [
        _region(
            "tight",
            "This translation is far too long for the tiny balloon",
            [10, 10, 60, 24],
            bubble_id="bub_tight",
            interior_bbox=[8, 8, 62, 26],
        )
    ]

    _final, results, warnings = render_translations(
        _blank_page(180, 120),
        regions,
        {"target_language": "en", "min_font_size": 18, "max_font_size": 18},
    )

    assert results[0]["overflow"] is True
    assert any("tight" in warning for warning in warnings)


def test_explicit_vertical_cjk_renders_columns():
    regions = [
        _region(
            "jp",
            "守れるのか未来を",
            [20, 20, 120, 240],
            orientation="vertical",
        )
    ]

    _final, results, _warnings = render_translations(
        _blank_page(200, 300),
        regions,
        {"target_language": "ja", "writing_mode": "vertical"},
    )

    assert results[0]["writing_mode"] == "vertical"
    assert len(results[0]["lines"]) > 1
    assert "".join(results[0]["lines"]) == "守れるのか未来を"


def test_vertical_request_falls_back_for_non_cjk_text():
    regions = [_region("en", "Hello there", [20, 20, 160, 240], orientation="vertical")]

    _final, results, warnings = render_translations(
        _blank_page(220, 300),
        regions,
        {"target_language": "en", "writing_mode": "vertical"},
    )

    assert results[0]["writing_mode"] == "horizontal"
    assert any("rendered horizontally" in warning for warning in warnings)


def test_script_detection_and_available_fonts():
    assert detect_script("hello", "en") == "latin"
    assert detect_script("こんにちは", "ja") == "japanese"
    assert detect_script("안녕하세요", "ko") == "korean"
    assert detect_script("مرحبا", "ar") == "arabic"
    assert available_fonts()
