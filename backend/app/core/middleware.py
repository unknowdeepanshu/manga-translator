from __future__ import annotations

import logging
import time
import uuid
from typing import Any

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.logging import request_id_var

logger = logging.getLogger("app.request")


class RequestContextMiddleware:
    """Attach a request id, emit structured access logs, and track duration."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = {
            key.decode("latin-1").lower(): value.decode("latin-1")
            for key, value in scope.get("headers") or []
        }
        request_id = (headers.get("x-request-id") or "").strip()
        if not request_id:
            request_id = f"req_{uuid.uuid4().hex[:20]}"

        token = request_id_var.set(request_id)
        started = time.perf_counter()
        status_code = 500
        error_code: str | None = None

        async def send_wrapper(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = int(message["status"])
                response_headers = MutableHeaders(scope=message)
                response_headers["X-Request-ID"] = request_id
                if status_code == 503:
                    response_headers.setdefault("Retry-After", "1")
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception:
            error_code = "internal_error"
            raise
        finally:
            duration_ms = round((time.perf_counter() - started) * 1000, 2)
            logger.info(
                "%s %s -> %s",
                scope.get("method"),
                scope.get("path"),
                status_code,
                extra={
                    "request_id": request_id,
                    "method": scope.get("method"),
                    "path": scope.get("path"),
                    "status_code": status_code,
                    "duration_ms": duration_ms,
                    "error_code": error_code,
                },
            )
            request_id_var.reset(token)


def current_request_id() -> str:
    return request_id_var.get()


def request_log_extra(**fields: Any) -> dict[str, Any]:
    return {"request_id": request_id_var.get(), **fields}
