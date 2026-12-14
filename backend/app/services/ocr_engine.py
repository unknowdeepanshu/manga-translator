from __future__ import annotations

import logging
import threading
from typing import Any

import numpy as np

from app.config import OCR_DEVICE
from app.utils.language_utils import paddle_lang_code

logger = logging.getLogger(__name__)

_lock = threading.Lock()
_predict_lock = threading.Lock()
_ocr_cache: dict[str, Any] = {}
_det_cache: dict[str, Any] = {}
_load_error: str | None = None
_loaded_info: dict[str, Any] = {
    "loaded": False,
    "device": OCR_DEVICE,
    "engines": [],
    "error": None,
}


def ocr_status() -> dict[str, Any]:
    return {**_loaded_info, "cached_langs": list(_ocr_cache.keys())}


def _init_paddleocr(lang: str):
    global _load_error
    from paddleocr import PaddleOCR

    kwargs: dict[str, Any] = {
        "lang": lang,
        "device": OCR_DEVICE,
        "use_doc_orientation_classify": False,
        "use_doc_unwarping": False,
        "use_textline_orientation": True,
    }
    try:
        return PaddleOCR(**kwargs)
    except TypeError:
        kwargs.pop("device", None)
        try:
            return PaddleOCR(**kwargs)
        except TypeError:
            return PaddleOCR(lang=lang)


def get_ocr(lang: str | None):
    global _load_error
    code = paddle_lang_code(lang)
    with _lock:
        if code in _ocr_cache:
            return _ocr_cache[code]
        try:
            engine = _init_paddleocr(code)
        except Exception as exc:  # noqa: BLE001
            _load_error = str(exc)
            _loaded_info["error"] = _load_error
            _loaded_info["loaded"] = False
            raise
        _ocr_cache[code] = engine
        _loaded_info["loaded"] = True
        _loaded_info["error"] = None
        if code not in _loaded_info["engines"]:
            _loaded_info["engines"].append(code)
        return engine


def _analyze_text_quality(text: str, confidence: float, image_info: dict[str, Any]) -> dict[str, Any]:
        """Analyze text quality and add quality flags to the region.
    
        Analyzes text for common manga OCR issues:
        - Punctuation noise (、 。 ー etc.)
        - Mixed scripts that look suspicious
        - Low confidence thresholds
        - Text length anomalies
    
        Args:
            text: Recognized text string
            confidence: OCR confidence score
            image_info: Original image dimensions for scale analysis
        
        Returns:
            dict with additional quality fields:
            - is_empty: boolean
            - text_length: int
            - has_punctuation_noise: boolean
            - suspicious_scripts: list of script types detected
            - low_confidence: boolean
            - quality_score: float (0.0-1.0)
        """
        if not text or not isinstance(text, str):
            return {
                "is_empty": True,
                "text_length": 0,
                "has_punctuation_noise": False,
                "suspicious_scripts": [],
                "low_confidence": True,
                "quality_score": 0.0,
            }
    
        # Count different character types
        cjk_count = sum(1 for ch in text if '\u3040' <= ch <= '\u30ff' or '\u3400' <= ch <= '\u4dbf')
        kana_count = sum(1 for ch in text if '\u30a0' <= ch <= '\u30ff')
        kokuji_count = sum(1 for ch in text if '\u4e00' <= ch <= '\u9fff')
        latin_count = sum(1 for ch in text if ch.isascii() and ch.isalpha())
        digit_count = sum(1 for ch in text if ch.isdigit())
    
        # Punctuation characters common in Japanese
        punctuation = ['、', '。', '!', '?', ',', '-', 'ー', '〜', '『', '』', '（', '）', '[', ']', '「', '」', '·']
        punct_count = sum(1 for ch in text if ch in punctuation)
    
        # Manga-specific suspicious patterns
        vertical_hair = 0  # 「 
        wave_dashes = text.count('—') + text.count('–')
        single_char = (text_length := len(text)) == 1
    
        # Check for excessive punctuation
        has_punctuation_noise = punct_count > max(3, int(len(text) * 0.4))
    
        # Suspicious: mixed scripts in a way that looks wrong
        suspicious_scripts = []
        if cjk_count > 0 and latin_count > len(text) // 2:
            suspicious_scripts.append("mixed_jp_en")
        if cjk_count == 0 and text_length < 3:
            suspicious_scripts.append("short_no_cjk")
    
        # Low confidence check
        low_confidence = confidence < 0.75
    
        # Quality score: weighted combination of factors
        base_score = confidence * 0.5
    
        # Bonus for clean text (low punctuation ratio)
        if punct_count > 0:
            punct_ratio = punct_count / max(1, len(text))
            if punct_ratio > 0.3:
                base_score *= 0.7
            elif punct_ratio > 0.15:
                base_score *= 0.8
    
        # Penalty for suspicious patterns
        if suspicious_scripts:
            base_score *= 0.6
    
        # Bonus for correct length expectations (manga text is usually not single char)
        if single_char and not has_punctuation_noise:
            base_score *= 0.5
        elif text_length > 5:
            base_score = min(1.0, base_score * 1.2)
    
        quality_score = round(max(0.0, min(1.0, base_score)), 4)
    
        return {
            "is_empty": False,
            "text_length": text_length,
            "has_punctuation_noise": has_punctuation_noise,
            "suspicious_scripts": suspicious_scripts,
            "low_confidence": low_confidence,
            "quality_score": quality_score,
        }


def get_detector():
    with _lock:
        if "default" in _det_cache:
            return _det_cache["default"]
        try:
            from paddleocr import TextDetection

            try:
                det = TextDetection(device=OCR_DEVICE)
            except TypeError:
                det = TextDetection()
            _det_cache["default"] = det
            _loaded_info["loaded"] = True
            if "text_detection" not in _loaded_info["engines"]:
                _loaded_info["engines"].append("text_detection")
            return det
        except Exception:
            return get_ocr("ch")


def _as_list(value: Any) -> list:
    if value is None:
        return []
    if hasattr(value, "tolist"):
        return value.tolist()
    return list(value)


def _first_present(data: dict[str, Any], keys: tuple[str, ...]) -> Any:
    for key in keys:
        value = data.get(key)
        if value is not None:
            return value
    return []


def parse_predict_result(result: Any) -> list[dict[str, Any]]:
    """Normalize PaddleOCR 3.x predict output into region dicts."""
    regions: list[dict[str, Any]] = []
    items = result
    if items is None:
        return regions
    if not isinstance(items, list):
        items = [items]
    for item in items:
        data = item
        if hasattr(item, "json") and callable(item.json):
            payload = item.json
            data = payload.get("res", payload) if isinstance(payload, dict) else item
        if hasattr(item, "__getitem__") and not isinstance(item, dict):
            try:
                data = dict(item)
            except Exception:
                data = getattr(item, "res", item)
        if not isinstance(data, dict):
            continue
        polys = _first_present(data, ("rec_polys", "dt_polys", "det_polys"))
        texts = _first_present(data, ("rec_texts", "rec_text"))
        scores = _first_present(data, ("rec_scores", "dt_scores", "rec_score"))
        polys = _as_list(polys)
        texts = _as_list(texts)
        scores = _as_list(scores)
        for i, poly in enumerate(polys):
            poly_list = [[float(p[0]), float(p[1])] for p in _as_list(poly)]
            text = texts[i] if i < len(texts) else ""
            score = float(scores[i]) if i < len(scores) else 0.0
            regions.append({"polygon": poly_list, "text": str(text), "confidence": score})
    return regions


def detect_image(image_bgr: np.ndarray) -> list[dict[str, Any]]:
    # PaddleOCR engines are not documented as thread-safe.  Serialize inference
    # so concurrent requests cannot corrupt shared model state; the FastAPI
    # layer still bounds queueing and keeps the event loop free.
    with _predict_lock:
        det = get_detector()
        if hasattr(det, "predict"):
            result = det.predict(image_bgr)
            parsed = parse_predict_result(result)
            if parsed:
                return parsed
        ocr = get_ocr("ch")
        result = ocr.predict(image_bgr)
        return parse_predict_result(result)


def recognize_image(image_bgr: np.ndarray, lang: str | None) -> list[dict[str, Any]]:
    with _predict_lock:
        ocr = get_ocr(lang)
        result = ocr.predict(image_bgr)
        return parse_predict_result(result)
