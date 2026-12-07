from __future__ import annotations

from pydantic import BaseModel


class LanguageDetectRequest(BaseModel):
    image_id: str
