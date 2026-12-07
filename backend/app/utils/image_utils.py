from __future__ import annotations

from io import BytesIO
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps


def read_image_bgr(path: str | Path) -> np.ndarray:
    data = Path(path).read_bytes()
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError(f"Unable to decode image: {path}")
    return img


def read_image_with_exif(path: str | Path) -> np.ndarray:
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode not in ("RGB", "L"):
            im = im.convert("RGB")
        elif im.mode == "L":
            im = im.convert("RGB")
        rgb = np.array(im)
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)


def write_image(path: str | Path, image_bgr: np.ndarray) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    ext = path.suffix.lower() or ".png"
    ok, buf = cv2.imencode(ext if ext != ".jpg" else ".jpg", image_bgr)
    if not ok:
        raise ValueError("Failed to encode image")
    path.write_bytes(buf.tobytes())


def image_to_png_bytes(image_bgr: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".png", image_bgr)
    if not ok:
        raise ValueError("Failed to encode PNG")
    return buf.tobytes()


def bgr_to_pil(image_bgr: np.ndarray) -> Image.Image:
    rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)
    return Image.fromarray(rgb)


def pil_to_bgr(image: Image.Image) -> np.ndarray:
    if image.mode != "RGB":
        image = image.convert("RGB")
    return cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR)


def maybe_downscale(image_bgr: np.ndarray, max_long_edge: int) -> tuple[np.ndarray, float]:
    h, w = image_bgr.shape[:2]
    long_edge = max(h, w)
    if long_edge <= max_long_edge:
        return image_bgr, 1.0
    scale = max_long_edge / float(long_edge)
    resized = cv2.resize(image_bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    return resized, scale


def overlay_polygons(
    image_bgr: np.ndarray,
    polygons: list[list[list[float]]],
    labels: list[str] | None = None,
    color: tuple[int, int, int] = (40, 180, 255),
    enabled: list[bool] | None = None,
) -> np.ndarray:
    vis = image_bgr.copy()
    for i, poly in enumerate(polygons):
        pts = np.array(poly, dtype=np.int32).reshape((-1, 1, 2))
        on = True if enabled is None else bool(enabled[i])
        c = color if on else (80, 80, 80)
        cv2.polylines(vis, [pts], isClosed=True, color=c, thickness=2)
        x, y = int(poly[0][0]), int(poly[0][1])
        tag = labels[i] if labels and i < len(labels) else str(i)
        cv2.putText(vis, tag, (x, max(12, y - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, c, 1, cv2.LINE_AA)
    return vis


def ensure_uint8(image: np.ndarray) -> np.ndarray:
    if image.dtype == np.uint8:
        return image
    image = np.clip(image, 0, 255)
    return image.astype(np.uint8)


def to_png_file(path: Path, image_bgr: np.ndarray) -> str:
    write_image(path, image_bgr)
    return str(path)


def thumbnail_bytes(image_bgr: np.ndarray, max_size: int = 256) -> bytes:
    h, w = image_bgr.shape[:2]
    scale = min(max_size / max(h, w), 1.0)
    small = cv2.resize(image_bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    return image_to_png_bytes(small)


def decode_upload(data: bytes) -> np.ndarray:
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        with Image.open(BytesIO(data)) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            img = cv2.cvtColor(np.array(im), cv2.COLOR_RGB2BGR)
    return img
