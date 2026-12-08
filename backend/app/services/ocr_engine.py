from __future__ import annotations

import threading
from typing import Any

import numpy as np

from app.config import OCR_DEVICE
from app.utils.language_utils import paddle_lang_code

_lock = threading.Lock()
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
    det = get_detector()
    if hasattr(det, "predict"):
        result = det.predict(image_bgr)
        parsed = parse_predict_result(result)
        if parsed:
            return parsed
    ocr = get_ocr("ch")
    result = ocr.predict(image_bgr)
    return parse_predict_result(result)


def recognize_image(
    image_bgr: np.ndarray, lang: str | None, **predict_kwargs: Any
) -> list[dict[str, Any]]:
    ocr = get_ocr(lang)
    filtered = {k: v for k, v in predict_kwargs.items() if v is not None}
    if filtered:
        try:
            result = ocr.predict(image_bgr, **filtered)
            return parse_predict_result(result)
        except TypeError:
            pass
    result = ocr.predict(image_bgr)
    return parse_predict_result(result)
