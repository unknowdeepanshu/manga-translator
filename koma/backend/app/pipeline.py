"""Image translation pipeline: preprocess -> OCR -> detect source language ->
translate -> clean/render translated image.

Real implementations are used when their optional dependencies are installed
(pytesseract + Tesseract binary, deep-translator). When they are not, the
pipeline raises PipelineUnavailable with an actionable message instead of
returning fabricated results.
"""
import os
import textwrap
import unicodedata
from typing import Callable

from PIL import Image, ImageDraw, ImageFont, ImageOps


class PipelineUnavailable(RuntimeError):
    pass


ProgressFn = Callable[[str, int], None]


def _noop(stage: str, pct: int) -> None:
    pass


def process_image(input_path: str, output_path: str, target_lang: str,
                  progress: ProgressFn = _noop) -> dict:
    """Returns {source_lang, regions:[{id,text,x,y,width,height,font_size}]}."""
    progress("preprocessing", 10)
    image = ImageOps.autocontrast(Image.open(input_path).convert("RGB"))

    progress("detecting", 25)
    progress("ocr", 40)
    ocr_regions = _ocr(image)  # may raise PipelineUnavailable

    progress("translating", 60)
    source_lang = detect_source_language([r["text"] for r in ocr_regions])
    regions = []
    for i, r in enumerate(ocr_regions):
        translated = _translate(r["text"], source_lang, target_lang)
        regions.append({**r, "id": f"region-{i}", "text": translated})

    progress("rendering", 80)
    _render(image, regions, output_path)
    progress("rendering", 100)
    return {"source_lang": source_lang, "regions": regions}


def _ocr(image: Image.Image) -> list[dict]:
    try:
        import pytesseract
    except ImportError as e:
        raise PipelineUnavailable(
            "OCR engine is not configured on the server. Install the optional "
            "pipeline dependencies (pytesseract + Tesseract) — see backend/API.md."
        ) from e
    try:
        data = pytesseract.image_to_data(image, output_type=pytesseract.Output.DICT)
    except Exception as e:  # pytesseract raises on missing tesseract binary
        raise PipelineUnavailable(
            f"OCR engine is not configured on the server (Tesseract unavailable: {e}). "
            "Install tesseract-ocr — see backend/API.md."
        ) from e
    regions = []
    for i, text in enumerate(data["text"]):
        text = (text or "").strip()
        if not text:
            continue
        regions.append({
            "text": text,
            "x": int(data["left"][i]), "y": int(data["top"][i]),
            "width": int(data["width"][i]), "height": int(data["height"][i]),
            "font_size": max(10, int(data["height"][i])),
        })
    return regions


def detect_source_language(texts: list[str]) -> str:
    """Script-based detection (good enough to route translation for ja/ko/zh)."""
    sample = " ".join(texts)
    counts = {"ja": 0, "ko": 0, "zh-CN": 0, "en": 0}
    for ch in sample:
        if not ch.strip():
            continue
        name = unicodedata.name(ch, "")
        if "HIRAGANA" in name or "KATAKANA" in name:
            counts["ja"] += 1
        elif "HANGUL" in name:
            counts["ko"] += 1
        elif "CJK" in name or "IDEOGRAPH" in name:
            counts["zh-CN"] += 1
        elif ch.isascii() and ch.isalpha():
            counts["en"] += 1
    best = max(counts, key=counts.get)
    return best if counts[best] > 0 else "unknown"


def _translate(text: str, source_lang: str, target_lang: str) -> str:
    if source_lang == target_lang:
        return text
    try:
        from deep_translator import GoogleTranslator
    except ImportError as e:
        raise PipelineUnavailable(
            "Translation provider is not configured on the server. Install the "
            "optional pipeline dependencies (deep-translator) — see backend/API.md."
        ) from e
    src = "auto" if source_lang == "unknown" else source_lang
    return GoogleTranslator(source=src, target=target_lang).translate(text)


def _font(size: int):
    for candidate in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "C:/Windows/Fonts/arial.ttf",
    ):
        if os.path.exists(candidate):
            try:
                return ImageFont.truetype(candidate, size)
            except Exception:
                pass
    return ImageFont.load_default()


def _render(image: Image.Image, regions: list[dict], output_path: str) -> None:
    draw = ImageDraw.Draw(image)
    w, h = image.size
    for r in regions:
        x, y = max(0, r["x"]), max(0, r["y"])
        x2, y2 = min(w, x + r["width"]), min(h, y + r["height"])
        # Clean the original text area, then draw the translation inside it.
        draw.rounded_rectangle([x, y, x2, y2], radius=4, fill=(255, 255, 255))
        font = _font(max(10, r["font_size"]))
        box_w = max(10, x2 - x - 6)
        lines: list[str] = []
        for para in r["text"].split("\n"):
            lines.extend(textwrap.wrap(para, width=max(8, box_w // max(8, r["font_size"] // 2))) or [""])
        ty = y + 3
        for line in lines[:12]:
            draw.text((x + 3, ty), line, fill=(36, 35, 33), font=font)
            ty += int(r["font_size"] * 1.25)
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    image.save(output_path, format="PNG")
