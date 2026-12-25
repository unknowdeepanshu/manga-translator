from __future__ import annotations

from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api import (
    bubbles,
    detection,
    health,
    image,
    language,
    ocr,
    panels,
    processing,
    text_removal,
)
from app.config import (
    CORS_ALLOW_CREDENTIALS,
    CORS_ALLOW_ORIGIN_REGEX,
    CORS_ALLOW_ORIGINS,
    OUTPUT_DIR,
    UPLOAD_DIR,
    ensure_dirs,
)
from app.core import concurrency
from app.core.errors import install_exception_handlers
from app.core.logging import configure_logging
from app.core.middleware import RequestContextMiddleware
from app.services.ocr.ocr_engine import log_runtime_diagnostics

ensure_dirs()
configure_logging()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    # Log the interpreter that actually booted this process: OCR failing
    # with "No module named 'paddleocr'" means uvicorn was started with a
    # bare/global python instead of backend\.venv\Scripts\python.exe.
    log_runtime_diagnostics("backend startup")
    yield
    concurrency.shutdown()


app = FastAPI(
    title="Manga Translator Test Bench",
    version="1.0.0",
    description="Manga/manhwa/manhua detection, OCR/extraction and text-removal APIs.",
    lifespan=lifespan,
)

# RequestContext first, CORS last: middleware added later wraps OUTER
# layers, so CORS runs first and answers valid preflight OPTIONS requests
# before any other middleware sees them. Origins are explicit (website dev
# ports + workbench) plus the chrome-extension:// regex — never "*" with
# credentials. The in-page panel's API calls carry the page origin, so they
# are proxied through the extension background worker instead (see
# koma/entrypoints/background.ts); direct extension-page calls use the
# chrome-extension:// origin matched by the regex.
app.add_middleware(RequestContextMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ALLOW_ORIGINS,
    allow_origin_regex=CORS_ALLOW_ORIGIN_REGEX or None,
    allow_credentials=CORS_ALLOW_CREDENTIALS,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Request-ID"],
    expose_headers=["X-Request-ID"],
)
install_exception_handlers(app)

prefix = "/api/v1"
app.include_router(health.router, prefix=prefix, tags=["health"])
app.include_router(image.router, prefix=prefix, tags=["image"])
app.include_router(language.router, prefix=prefix, tags=["language"])
app.include_router(detection.router, prefix=prefix, tags=["detection"])
app.include_router(ocr.router, prefix=prefix, tags=["ocr"])
app.include_router(bubbles.router, prefix=prefix, tags=["bubbles"])
app.include_router(panels.router, prefix=prefix, tags=["panels"])
app.include_router(text_removal.router, prefix=prefix, tags=["text-removal"])
app.include_router(processing.router, prefix=prefix, tags=["pipeline"])
# Website auth, credits, provider calls, and orchestration own that contract;
# the Python account/job and primary translation-overlay routers are retired.

app.mount("/files/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")
app.mount("/files/outputs", StaticFiles(directory=str(OUTPUT_DIR)), name="outputs")


@app.get("/")
def root():
    return {"service": "manga-translator", "docs": "/docs", "health": "/api/v1/health"}
