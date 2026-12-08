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
        sigma = float(opts.get("sharpen_sigma") or 1.5)
        out = unsharp_mask(out, sigma=sigma, amount=amount)

    thresh = opts.get("threshold")
    if thresh not in (None, False, "", 0, "none"):
        gray = cv2.cvtColor(out, cv2.COLOR_BGR2GRAY)
        if thresh in ("otsu", "auto"):
            _, binary = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        elif thresh in ("adaptive",):
            h, w = gray.shape[:2]
            block = int(opts.get("adaptive_block_size") or 0)
            if block < 3:
                block = max(15, min(51, int(round(min(h, w) * 0.09)) | 1))
            elif block % 2 == 0:
                block += 1
            c_val = int(opts.get("adaptive_c") or 9)
            binary = cv2.adaptiveThreshold(
                gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, block, c_val
            )
        else:
            _, binary = cv2.threshold(gray, int(thresh), 255, cv2.THRESH_BINARY)
        out = cv2.cvtColor(binary, cv2.COLOR_GRAY2BGR)

    return ensure_uint8(out)


def unsharp_mask(
    image_bgr: np.ndarray, sigma: float = 1.1, amount: float = 0.7
) -> np.ndarray:
    """Gentle edge sharpening that crisps blurry glyphs without haloing thin strokes."""
    blur = cv2.GaussianBlur(image_bgr, (0, 0), max(0.3, float(sigma)))
    return ensure_uint8(cv2.addWeighted(image_bgr, 1.0 + amount, blur, -amount, 0))


def clahe_enhance(
    image_bgr: np.ndarray,
    clip_limit: float = 2.0,
    denoise: bool = False,
    sharpen: bool = True,
) -> np.ndarray:
    """Enhance local text contrast while optionally suppressing scan ringing."""
    work = image_bgr
    if denoise:
        work = cv2.bilateralFilter(work, 5, 32, 32)
    lab = cv2.cvtColor(work, cv2.COLOR_BGR2LAB)
    l, a, b = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=max(0.5, float(clip_limit)), tileGridSize=(8, 8))
    l = clahe.apply(l)
    enhanced = cv2.cvtColor(cv2.merge((l, a, b)), cv2.COLOR_LAB2BGR)
    if sharpen:
        enhanced = unsharp_mask(enhanced, sigma=1.1, amount=0.65)
    return ensure_uint8(enhanced)


def adaptive_binarize(
    image_bgr: np.ndarray,
    block_size: int | None = None,
    c: int = 9,
) -> np.ndarray:
    """Adaptive Gaussian binarization tuned for uneven/shaded manga bubble crops."""
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    gray = cv2.bilateralFilter(gray, 5, 28, 28)
    h, w = gray.shape[:2]
    if block_size is None:
        block = max(15, min(51, int(round(min(h, w) * 0.11)) | 1))
    else:
        block = max(3, int(block_size) | 1)
    binary = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, block, c
    )
    return cv2.cvtColor(binary, cv2.COLOR_GRAY2BGR)


def estimate_background_is_dark(
    image_bgr: np.ndarray, mask: np.ndarray | None = None
) -> bool:
    """Estimate whether the bubble paper/background is dark (white text on dark fill)."""
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    if mask is not None and cv2.countNonZero(mask) > 0:
        samples = gray[mask > 0]
    else:
        samples = gray.reshape(-1)
    if samples.size == 0:
        return False
    # Check both overall median and bright-vs-dark background tail so dense
    # white text inside a dark balloon or thick dark art inside a white balloon
    # does not flip polarity.
    median_val = float(np.median(samples))
    p75 = float(np.percentile(samples, 75))
    p25 = float(np.percentile(samples, 25))
    if median_val < 110.0 and p75 < 165.0:
        return True
    if median_val < 95.0:
        return True
    # If border/outer pixels are predominantly dark while strokes are bright:
    if mask is None and min(gray.shape[:2]) >= 8:
        edge = np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])
        if float(np.median(edge)) < 90.0 and p25 < 60.0:
            return True
    return False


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
    dark_background = estimate_background_is_dark(image_bgr)
    scale = _retry_upscale(image_bgr)
    upscaled = preprocess(
        image_bgr,
        {"upscale": scale, "grayscale": True, "sharpen": True, "sharpen_sigma": 1.1, "sharpen_amount": 0.7},
    )
    variants = {
        "original": image_bgr,
        "contrast": clahe_enhance(image_bgr, clip_limit=2.0, denoise=True, sharpen=True),
        "upscale": upscaled,
        "adaptive": adaptive_binarize(upscaled),
        "binarize": preprocess(upscaled, {"grayscale": True, "threshold": "otsu"}),
    }
    if dark_background:
        inverted = cv2.bitwise_not(image_bgr)
        variants["invert"] = inverted
        variants["invert_upscale"] = cv2.bitwise_not(upscaled)
        variants["invert_adaptive"] = adaptive_binarize(cv2.bitwise_not(upscaled))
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
