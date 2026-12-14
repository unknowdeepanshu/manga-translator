from __future__ import annotations

from fastapi import APIRouter

from app.core.concurrency import concurrency_status
from app.services.ocr_engine import ocr_status
from app.services.text_renderer import available_fonts
from app.storage.local_storage import store

router = APIRouter()

MODULES = [
    {"id": "upload", "name": "Image upload", "ready": True},
    {"id": "preprocess", "name": "Preprocessing", "ready": True},
    {"id": "detection", "name": "Text detection", "ready": True},
    {"id": "ocr", "name": "OCR (PaddleOCR)", "ready": True, "lazy": True},
    {"id": "bubbles", "name": "Speech bubble detection", "ready": True},
    {"id": "panels", "name": "Panel detection / association", "ready": True},
    {"id": "text_removal", "name": "Text removal / inpaint", "ready": True},
    {"id": "translation", "name": "Translation", "ready": True},
    {"id": "rendering", "name": "Adaptive text rendering", "ready": True},
    {"id": "pipeline", "name": "Full pipeline", "ready": True},
]


@router.get("/health")
def health():
    stats = store.stats()
    ocr = ocr_status()
    return {
        "status": "ok",
        "backend": "fastapi",
        "ocr": ocr,
        "modules": MODULES,
        "concurrency": concurrency_status(),
        "fonts": available_fonts(),
        "stats": {
            "images": stats.get("image_count", 0),
            "ocr_success": stats.get("ocr_success", 0),
            "ocr_failed": stats.get("ocr_failed", 0),
            "average_ms": stats.get("average_ms", {}),
        },
    }


@router.get("/stats")
def stats():
    return store.stats()
