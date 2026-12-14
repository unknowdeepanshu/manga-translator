from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.core.logging import get_request_id

logger = logging.getLogger(__name__)


class AppError(Exception):
    """Application error with a stable machine-readable code."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        details: Any | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers or {}


def error_payload(
    *,
    status_code: int,
    code: str,
    message: str,
    detail: Any | None = None,
    details: Any | None = None,
) -> dict[str, Any]:
    if detail is None:
        detail = message
    return {
        "success": False,
        "request_id": get_request_id(),
        "error": {
            "code": code,
            "message": message,
            "details": details,
        },
        # Kept for backwards compatibility with the existing frontend and
        # integrations that read FastAPI's `detail` field.
        "detail": detail,
    }


def _http_error_code(status_code: int) -> str:
    return {
        400: "bad_request",
        401: "unauthorized",
        403: "forbidden",
        404: "not_found",
        409: "conflict",
        413: "payload_too_large",
        415: "unsupported_media_type",
        422: "validation_error",
        429: "rate_limited",
        500: "internal_error",
        502: "provider_error",
        503: "service_unavailable",
        504: "processing_timeout",
    }.get(status_code, "http_error")


def install_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def app_error_handler(_request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content=error_payload(
                status_code=exc.status_code,
                code=exc.code,
                message=exc.message,
                detail=exc.message,
                details=exc.details,
            ),
            headers=exc.headers,
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        errors = []
        for error in exc.errors():
            errors.append(
                {
                    "loc": list(error.get("loc") or []),
                    "message": error.get("msg"),
                    "type": error.get("type"),
                }
            )
        return JSONResponse(
            status_code=422,
            content=error_payload(
                status_code=422,
                code="validation_error",
                message="The request payload is invalid.",
                detail=errors,
                details=errors,
            ),
        )

    @app.exception_handler(HTTPException)
    async def http_error_handler(_request: Request, exc: HTTPException) -> JSONResponse:
        detail = exc.detail
        message = detail if isinstance(detail, str) else "The request failed."
        return JSONResponse(
            status_code=exc.status_code,
            content=error_payload(
                status_code=exc.status_code,
                code=_http_error_code(exc.status_code),
                message=message,
                detail=detail,
                details=None if isinstance(detail, str) else detail,
            ),
            headers=exc.headers,
        )

    @app.exception_handler(Exception)
    async def unhandled_error_handler(_request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled request error", exc_info=exc)
        return JSONResponse(
            status_code=500,
            content=error_payload(
                status_code=500,
                code="internal_error",
                message="An unexpected server error occurred.",
            ),
        )
