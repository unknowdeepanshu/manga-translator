"""Scoped lifecycle helpers for newly-created processing data.

Historical uploads and outputs do not carry ``ephemeral-v1`` and are never
selected by these helpers.  A result is removed only from a marked scope and
only after its result response has been handed to Starlette's background task.
This keeps the file available for the response body while making the normal
job delivery path non-retaining.
"""

from __future__ import annotations

import logging

from app import config
from app.storage.local_storage import store

logger = logging.getLogger(__name__)

EPHEMERAL_SCOPE = "ephemeral-v1"


def is_ephemeral(image_id: str) -> bool:
    """Return true only for images explicitly created in the new scope."""

    try:
        return store.load_meta(image_id).get("storage_scope") == EPHEMERAL_SCOPE
    except (FileNotFoundError, KeyError, TypeError, ValueError):
        return False


def cleanup_ephemeral_image(image_id: str) -> bool:
    """Delete one newly-created processing scope, never historical data.

    Cleanup is best-effort and deliberately does not raise from a response
    background task.  A false return means the image was unmarked or already
    absent; callers can safely leave the job's delivery metadata intact.
    """

    if not config.EPHEMERAL_CLEANUP_AFTER_DELIVERY or not is_ephemeral(image_id):
        return False
    try:
        store.delete_image(image_id)
    except Exception:  # noqa: BLE001 - cleanup must not break delivery
        logger.exception("Ephemeral processing cleanup failed", extra={"image_id": image_id})
        return False
    logger.info("Removed ephemeral processing data", extra={"image_id": image_id})
    return True


def cleanup_if_ephemeral(image_id: str) -> bool:
    """Alias for failure/cancellation paths where no result is deliverable."""

    return cleanup_ephemeral_image(image_id)
