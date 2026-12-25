from __future__ import annotations

from typing import Any

import cv2
import numpy as np

from app.utils.image_utils import ensure_uint8


def preprocess(image_bgr: np.ndarray, options: dict[str, Any] | None = None) -> np.ndarray:
    opts = options or {}
    out = image_bgr.copy()

    if opts.get("correct_orientation"):
        out = _correct_orientation(out)

    scale = float(opts.get("upscale") or 1.0)
    if scale > 1.01:
        h, w = out.shape[:2]
        out = cv2.resize(out, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_CUBIC)

    if opts.get("grayscale"):
        gray = cv2.cvtColor(out, cv2.COLOR_BGR2GRAY)
        out = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)

    contrast = float(opts.get("contrast") or 1.0)
    if abs(contrast - 1.0) > 0.01:
        lab = cv2.cvtColor(out, cv2.COLOR_BGR2LAB)
        l, a, b = cv2.split(lab)
        clip = float(opts.get("clip_limit") or 2.0)
        clahe = cv2.createCLAHE(clipLimit=max(clip * contrast, 0.5), tileGridSize=(8, 8))
        l = clahe.apply(l)
        out = cv2.cvtColor(cv2.merge((l, a, b)), cv2.COLOR_LAB2BGR)

    if opts.get("denoise"):
        h_param = int(opts.get("denoise_h") or 7)
        out = cv2.fastNlMeansDenoisingColored(out, None, h_param, h_param, 7, 21)

    if opts.get("sharpen"):
        amount = float(opts.get("sharpen_amount") or 1.0)
        blur = cv2.GaussianBlur(out, (0, 0), 3)
        out = cv2.addWeighted(out, 1 + amount, blur, -amount, 0)

    thresh = opts.get("threshold")
    if thresh not in (None, False, "", 0, "none"):
        gray = cv2.cvtColor(out, cv2.COLOR_BGR2GRAY)
        if thresh in ("otsu", "auto"):
            _, binary = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        elif thresh in ("adaptive",):
            binary = cv2.adaptiveThreshold(
                gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 10
            )
        else:
            _, binary = cv2.threshold(gray, int(thresh), 255, cv2.THRESH_BINARY)
        out = cv2.cvtColor(binary, cv2.COLOR_GRAY2BGR)

    return ensure_uint8(out)


def _retry_upscale(image_bgr: np.ndarray, target_short: float = 256.0) -> float:
    """Pick an upscale that gives small OCR crops a usable text height."""
    height, width = image_bgr.shape[:2]
    short = max(1, min(height, width))
    return max(1.5, min(4.0, target_short / short))


def ocr_variants(image_bgr: np.ndarray) -> dict[str, np.ndarray]:
    """Light variants for OCR retry without stacking every filter.

    Small manga lettering needs a larger, sharpened crop before PaddleOCR can
    recognise it.  Dark balloons are inverted because the recognizer expects
    dark text on a light background.
    """
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    dark_background = float(np.median(gray)) < 120.0
    scale = _retry_upscale(image_bgr)
    variants = {
        "original": image_bgr,
        "contrast": preprocess(image_bgr, {"contrast": 1.45, "sharpen": True}),
        "upscale": preprocess(
            image_bgr, {"upscale": scale, "grayscale": True, "sharpen": True}
        ),
        "binarize": preprocess(image_bgr, {"grayscale": True, "threshold": "otsu"}),
    }
    if dark_background:
        variants["invert"] = cv2.bitwise_not(image_bgr)
        variants["invert_upscale"] = cv2.bitwise_not(
            preprocess(
                image_bgr, {"upscale": scale, "grayscale": True, "sharpen": True}
            )
        )
    return variants


def _correct_orientation(image_bgr: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(gray, 50, 150)
    lines = cv2.HoughLines(edges, 1, np.pi / 180, 180)
    if lines is None:
        return image_bgr
    angles = []
    for rho_theta in lines[:40]:
        rho, theta = rho_theta[0]
        deg = (theta * 180 / np.pi) - 90
        if abs(deg) < 15:
            angles.append(deg)
    if not angles:
        return image_bgr
    angle = float(np.median(angles))
    if abs(angle) < 0.8:
        return image_bgr
    h, w = image_bgr.shape[:2]
    matrix = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    return cv2.warpAffine(image_bgr, matrix, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
