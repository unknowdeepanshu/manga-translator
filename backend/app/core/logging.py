from __future__ import annotations

import json
import logging
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Any

from app import config

request_id_var: ContextVar[str] = ContextVar("request_id", default="-")

_EXTRA_FIELDS = ("method", "path", "status_code", "duration_ms", "job_id", "error_code")


class JsonFormatter(logging.Formatter):
    """Small structured formatter that keeps request_id on every log line."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            "request_id": getattr(record, "request_id", request_id_var.get()),
        }
        for field in _EXTRA_FIELDS:
            value = getattr(record, field, None)
            if value is not None:
                payload[field] = value
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False, default=str)


def configure_logging() -> None:
    """Configure the application logger once, without touching uvicorn loggers."""

    app_logger = logging.getLogger("app")
    app_logger.setLevel(getattr(logging, config.LOG_LEVEL, logging.INFO))
    app_logger.propagate = False
    if any(getattr(handler, "_manga_translator_handler", False) for handler in app_logger.handlers):
        return

    handler = logging.StreamHandler()
    handler._manga_translator_handler = True  # type: ignore[attr-defined]
    if config.LOG_JSON:
        handler.setFormatter(JsonFormatter())
    else:
        handler.setFormatter(
            logging.Formatter(
                "%(asctime)s %(levelname)s %(name)s [%(request_id)s] %(message)s"
            )
        )
    app_logger.addHandler(handler)


def get_request_id() -> str:
    return request_id_var.get()


def log_extra(**fields: Any) -> dict[str, Any]:
    """Return logging `extra` with the current request id attached."""

    return {"request_id": request_id_var.get(), **fields}
