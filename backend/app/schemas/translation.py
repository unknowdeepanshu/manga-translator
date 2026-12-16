from __future__ import annotations

from pydantic import BaseModel, Field


class GlossaryEntry(BaseModel):
    source: str
    target: str


class TranslateRequest(BaseModel):
    image_id: str
    source_lang: str = "ja"
    target_lang: str = "en"
    provider: str | None = None
    region_ids: list[str] | None = None
    edits: dict[str, str] | None = None
    glossary: list[GlossaryEntry] = Field(default_factory=list)
    context: str | None = None


class TranslatedLine(BaseModel):
    region_id: str
    source_text: str
    translated_text: str
    provider: str
    # "ok" | "failed" (original text kept) | "empty" (no OCR text).
    status: str = "ok"
    target_lang: str | None = None
    edited: bool = False


class TranslateResponse(BaseModel):
    image_id: str
    source_lang: str
    target_lang: str
    provider: str
    lines: list[TranslatedLine]
    elapsed_ms: float
    warnings: list[str] = Field(default_factory=list)
