from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api import bubbles, detection, health, image, language, ocr, panels, processing, rendering, text_removal, translation
from app.config import OUTPUT_DIR, UPLOAD_DIR, ensure_dirs

ensure_dirs()

app = FastAPI(
    title="Manga Translator Test Bench",
    version="0.1.0",
    description="Local testing APIs for manga/manhwa/manhua translation stages.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

prefix = "/api/v1"
app.include_router(health.router, prefix=prefix, tags=["health"])
app.include_router(image.router, prefix=prefix, tags=["image"])
app.include_router(language.router, prefix=prefix, tags=["language"])
app.include_router(detection.router, prefix=prefix, tags=["detection"])
app.include_router(ocr.router, prefix=prefix, tags=["ocr"])
app.include_router(bubbles.router, prefix=prefix, tags=["bubbles"])
app.include_router(panels.router, prefix=prefix, tags=["panels"])
app.include_router(text_removal.router, prefix=prefix, tags=["text-removal"])
app.include_router(translation.router, prefix=prefix, tags=["translation"])
app.include_router(rendering.router, prefix=prefix, tags=["rendering"])
app.include_router(processing.router, prefix=prefix, tags=["pipeline"])

app.mount("/files/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")
app.mount("/files/outputs", StaticFiles(directory=str(OUTPUT_DIR)), name="outputs")


@app.get("/")
def root():
    return {"service": "manga-translator", "docs": "/docs", "health": "/api/v1/health"}
