from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", BASE_DIR / "uploads"))
OUTPUT_DIR = Path(os.getenv("OUTPUT_DIR", BASE_DIR / "outputs"))
MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_MB", "25")) * 1024 * 1024
MAX_IMAGE_PIXELS = _env_int("MAX_IMAGE_PIXELS", 50_000_000)
OCR_DEVICE = os.getenv("OCR_DEVICE", "cpu")
OCR_LANG_DEFAULT = os.getenv("OCR_LANG_DEFAULT", "japan")
# ``free`` is an opt-in conservative profile for small CPU/RAM instances. It
# changes only defaults; every individual setting remains overridable. The
# normal profile preserves the existing bounded defaults.
CPU_RESOURCE_PROFILE = os.getenv("CPU_RESOURCE_PROFILE", "balanced").strip().lower()
_FREE_CPU = CPU_RESOURCE_PROFILE in {"free", "cpu", "low-memory", "low_memory"}
TILE_HEIGHT = int(os.getenv("TILE_HEIGHT", "1600"))
TILE_OVERLAP = int(os.getenv("TILE_OVERLAP", "200"))
MAX_IMAGE_LONG_EDGE = int(os.getenv("MAX_IMAGE_LONG_EDGE", "4096"))

# --- Tall manga / manhwa segmentation ---------------------------------------
# PaddleOCR's text detector internally caps the longest side at 4000 px
# (``max_side_limit`` in PaddleX).  Feeding a 900x16000 webtoon straight in
# therefore shrinks it to 225x4000 before recognition, which destroys small
# lettering.  Tall pages are instead split into full-width vertical segments
# no taller than this limit.  The limit is kept configurable so it can follow
# a future model upgrade, but it should not be raised blindly: the recogniser
# itself still has a fixed input cap.
MAX_PROCESSING_SIDE = max(256, _env_int("MAX_PROCESSING_SIDE", 4000))
# Overlap is measured in original pixels.  It gives the OCR/bubble stages a
# second, complete view of dialogue that crosses a cut.  It is clamped to half
# a segment so a plan is always possible.
IMAGE_SEGMENT_OVERLAP = max(0, _env_int("IMAGE_SEGMENT_OVERLAP", 256))
IMAGE_SEGMENT_ENABLED = _env_bool("IMAGE_SEGMENT_ENABLED", True)
IMAGE_SEGMENT_GAP_AWARE = _env_bool("IMAGE_SEGMENT_GAP_AWARE", True)
IMAGE_SEGMENT_GAP_MIN_HEIGHT = max(4, _env_int("IMAGE_SEGMENT_GAP_MIN_HEIGHT", 16))
IMAGE_SEGMENT_GAP_MAX_SEARCH = max(0, _env_int("IMAGE_SEGMENT_GAP_MAX_SEARCH", 512))
# OCR inference is serialised by the Paddle engine, so the default is 1 to
# avoid holding several large segment buffers in memory.  Increase only when
# the engine/device can actually run segments in parallel.
IMAGE_SEGMENT_CONCURRENCY = max(1, _env_int("IMAGE_SEGMENT_CONCURRENCY", 1))
# How many images of one translation job run at the same time.  Bounded so a
# 30+ image batch cannot exhaust memory; each image still runs the exact same
# pipeline (/process), failures are isolated per image and refunded.
# How many translation jobs run at once, across all users. This is the global
# bound: without it, every submitted job spawned its own daemon thread (and
# per-job image pool), so N jobs meant N unbounded thread sets competing for
# the same CPU/RAM. Queued jobs wait in the shared pool's queue.
# Deep Translator (GoogleTranslator) baseline provider: no API key required.
# Its transport has no timeout parameter, so each call is time-boxed in the
# provider; retries are per chunk with exponential backoff.

# Concurrency and reliability settings.  These are deliberately conservative:
# the service is still designed to run on one CPU-only machine while allowing
# a larger number of queued requests (roughly 100) to wait safely.
MAX_CONCURRENT_REQUESTS = _env_int("MAX_CONCURRENT_REQUESTS", 100)
REQUEST_QUEUE_TIMEOUT_SECONDS = _env_float("REQUEST_QUEUE_TIMEOUT_SECONDS", 75.0)
OCR_MAX_CONCURRENCY = max(1, _env_int("OCR_MAX_CONCURRENCY", 1))
OCR_TIMEOUT_SECONDS = _env_float("OCR_TIMEOUT_SECONDS", 240.0)
INPAINT_MAX_CONCURRENCY = max(1, _env_int("INPAINT_MAX_CONCURRENCY", 1 if _FREE_CPU else 2))
INPAINT_PROCESS_WORKERS = max(0, _env_int("INPAINT_PROCESS_WORKERS", 0 if _FREE_CPU else 2))
INPAINT_TIMEOUT_SECONDS = _env_float("INPAINT_TIMEOUT_SECONDS", 120.0)
IO_MAX_THREADS = max(2, _env_int("IO_MAX_THREADS", 16))
# Keep only a small number of language-specific PaddleOCR engines resident.
# One engine is usually enough for a deployment; two avoids churn when a
# second script is genuinely used while preventing unbounded RAM growth.
OCR_MODEL_CACHE_MAX_LANGS = max(1, _env_int("OCR_MODEL_CACHE_MAX_LANGS", 2))
LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
LOG_JSON = _env_bool("LOG_JSON", True)

# CORS: the Chrome extension calls the backend from a chrome-extension://
# origin.  List explicit web origins here and allow extension origins through
# a regex.  Credentials are disabled automatically when "*" is used.
CORS_ALLOW_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ALLOW_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000,http://localhost:3010,http://127.0.0.1:3010",
    ).split(",")
    if origin.strip()
]
CORS_ALLOW_ORIGIN_REGEX = os.getenv("CORS_ALLOW_ORIGIN_REGEX", r"chrome-extension://.*")
CORS_ALLOW_CREDENTIALS = "*" not in CORS_ALLOW_ORIGINS

# New processing uploads are explicitly marked as ephemeral.  Cleanup is
# performed only after a result response is sent (or when no result can be
# delivered); unmarked historical files are never selected.
EPHEMERAL_CLEANUP_AFTER_DELIVERY = _env_bool(
    "EPHEMERAL_CLEANUP_AFTER_DELIVERY", True
)

ALLOWED_CONTENT_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}


def ensure_dirs() -> None:
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
