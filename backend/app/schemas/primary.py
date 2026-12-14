from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.translation import GlossaryEntry

REGION_TYPES = {
    "speech_bubble",
    "narration_box",
    "floating_text",
    "sound_effect",
    "unknown",
}

_REGION_TYPE_ALIASES = {
    "speech": "speech_bubble",
    "balloon": "speech_bubble",
    "narration": "narration_box",
    "caption": "narration_box",
    "caption_box": "narration_box",
    "sfx": "sound_effect",
    "effect": "sound_effect",
    "free_text": "floating_text",
    "text": "floating_text",
    "page_number": "unknown",
}


class Position(BaseModel):
    x: int
    y: int
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class ImageInfo(BaseModel):
    width: int
    height: int
    url: str | None = None


class PrimaryRegionInput(BaseModel):
    """A text region accepted by the primary APIs.

    It accepts both the new frontend shape (``position`` / ``original_text``)
    and the existing OCR shape (``bbox`` / ``text``) so the same payload can be
    forwarded between the three endpoints.
    """

    model_config = ConfigDict(extra="ignore")

    region_id: str | None = None
    original_text: str | None = None
    text: str | None = None
    translated_text: str | None = None
    region_type: str | None = None
    position: Position | None = None
    bbox: list[float] | None = None
    polygon: list[list[float]] | None = None
    orientation: str | None = None
    reading_direction: str | None = None
    bubble_id: str | None = None
    confidence: float | None = Field(default=1.0, ge=0.0, le=1.0)
    enabled: bool = True

    @field_validator("bbox")
    @classmethod
    def validate_bbox(cls, value: list[float] | None) -> list[float] | None:
        if value is not None:
            if len(value) != 4:
                raise ValueError("bbox must contain [x, y, width, height].")
            if value[2] <= 0 or value[3] <= 0:
                raise ValueError("bbox width and height must be positive.")
        return value

    @field_validator("polygon")
    @classmethod
    def validate_polygon(cls, value: list[list[float]] | None) -> list[list[float]] | None:
        if value is not None:
            if len(value) < 3:
                raise ValueError("polygon must contain at least three points.")
            for point in value:
                if len(point) != 2:
                    raise ValueError("each polygon point must contain x and y.")
        return value

    @model_validator(mode="after")
    def fill_compatibility_fields(self) -> "PrimaryRegionInput":
        text = self.original_text or self.text or self.translated_text or ""
        self.original_text = text
        self.text = self.text or text
        if self.position is None and self.bbox is not None:
            self.position = Position(
                x=int(round(self.bbox[0])),
                y=int(round(self.bbox[1])),
                width=max(1, int(round(self.bbox[2]))),
                height=max(1, int(round(self.bbox[3]))),
            )
        if self.bbox is None and self.position is not None:
            self.bbox = [
                float(self.position.x),
                float(self.position.y),
                float(self.position.width),
                float(self.position.height),
            ]
        if self.region_type:
            normalized = str(self.region_type).strip().lower()
            self.region_type = _REGION_TYPE_ALIASES.get(normalized, normalized)
            if self.region_type not in REGION_TYPES:
                self.region_type = "unknown"
        return self


class OcrDetectRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    image_id: str | None = None
    language: str | None = None
    source_language: str | None = None
    target_language: str | None = None
    confidence_threshold: float = Field(default=0.5, ge=0.0, le=1.0)
    bubble_refinement: bool = True
    retry_low_confidence: bool = True
    use_preprocessed: bool = False
    include_polygon: bool = True
    max_regions: int | None = Field(default=None, ge=1, le=500)

    @model_validator(mode="after")
    def require_image(self) -> "OcrDetectRequest":
        if not self.image_id:
            self.image_id = None
        return self


class TextRemovalApplyRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    image_id: str | None = None
    regions: list[PrimaryRegionInput] | None = None
    region_ids: list[str] | None = None
    expand_px: int = Field(default=4, ge=0, le=32)
    method: str = "telea"
    inpaint_radius: int = Field(default=3, ge=1, le=25)
    adaptive_expansion: bool = True
    protect_bubble_boundaries: bool = True

    @field_validator("method")
    @classmethod
    def validate_method(cls, value: str) -> str:
        normalized = (value or "telea").lower()
        if normalized not in {"telea", "ns", "lama"}:
            raise ValueError("method must be one of: telea, ns, lama.")
        return normalized


class TranslationOverlayRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    image_id: str | None = None
    image_width: int | None = Field(default=None, gt=0)
    image_height: int | None = Field(default=None, gt=0)
    regions: list[PrimaryRegionInput] | None = None
    source_language: str = "auto"
    target_language: str = "en"
    provider: str | None = None
    context: str | None = None
    glossary: list[GlossaryEntry] = Field(default_factory=list)
    font_family: str | None = None
    font_size: int | None = Field(default=None, ge=6, le=96)
    min_font_size: int = Field(default=10, ge=6, le=48)
    max_font_size: int = Field(default=22, ge=8, le=72)
    fit_text: bool = True
    preserve_line_breaks: bool = True
    writing_mode: Literal["auto", "horizontal", "vertical"] = "auto"
    merge_overlapping_regions: bool = True
    render: bool = True

    @model_validator(mode="after")
    def validate_font_range(self) -> "TranslationOverlayRequest":
        if self.min_font_size > self.max_font_size:
            raise ValueError("min_font_size must be less than or equal to max_font_size.")
        return self


class PrimaryOcrTextRegion(BaseModel):
    region_id: str
    original_text: str
    bbox: list[int]
    polygon: list[list[float]] | None = None
    position: Position
    source_language: str
    region_type: str
    confidence: float
    orientation: str
    reading_direction: str
    bubble_id: str | None = None
    enabled: bool = True


class PrimaryOcrResponse(BaseModel):
    success: bool = True
    request_id: str
    job_id: str
    image_id: str
    image: ImageInfo
    image_url: str
    source_language: str
    source_language_code: str
    target_language: str
    text_regions: list[PrimaryOcrTextRegion]
    warnings: list[str] = Field(default_factory=list)
    processing_time_ms: float


class TextRemovalRegionStatus(BaseModel):
    region_id: str
    status: str
    removed: bool
    mask_pixels: int = 0
    mask_coverage: float | None = None


class PrimaryTextRemovalResponse(BaseModel):
    success: bool = True
    request_id: str
    job_id: str
    image_id: str
    image: ImageInfo
    status: str
    cleaned_image_url: str
    method: str
    processed_region_ids: list[str] = Field(default_factory=list)
    regions: list[TextRemovalRegionStatus] = Field(default_factory=list)
    mask_pixels: int = 0
    mask_url: str | None = None
    mask_overlay_url: str | None = None
    warnings: list[str] = Field(default_factory=list)
    processing_time_ms: float


class OverlayStyle(BaseModel):
    position: str = "absolute"
    left: str = "0px"
    top: str = "0px"
    width: str = "0px"
    height: str = "0px"
    fontFamily: str = "Arial, sans-serif"
    fontSize: str = "18px"
    fontWeight: str = "500"
    color: str = "#222222"
    textAlign: str = "center"
    lineHeight: str = "1.3"
    whiteSpace: str = "pre-wrap"
    overflowWrap: str = "anywhere"
    writingMode: str = "horizontal-tb"
    display: str = "flex"
    alignItems: str = "center"
    justifyContent: str = "center"
    padding: str = "4px"
    boxSizing: str = "border-box"


class OverlayRenderOptions(BaseModel):
    enabled: bool = True
    fitText: bool = True
    preserveLineBreaks: bool = True
    maxFontSize: int = 22
    minFontSize: int = 10


class OverlayTextRegion(BaseModel):
    region_id: str
    source_region_ids: list[str] = Field(default_factory=list)
    original_text: str
    translated_text: str
    region_type: str = "unknown"
    position: Position
    style: OverlayStyle
    render: OverlayRenderOptions
    direction: str = "horizontal"
    confidence: float | None = None


class TranslationOverlayResponse(BaseModel):
    success: bool = True
    request_id: str
    job_id: str
    image_id: str | None = None
    image: ImageInfo
    source_language: str
    target_language: str
    text_regions: list[OverlayTextRegion]
    provider: str | None = None
    warnings: list[str] = Field(default_factory=list)
    processing_time_ms: float


class JobStatusResponse(BaseModel):
    success: bool = True
    job_id: str
    status: str
    result: dict[str, Any] | None = None
    error: str | None = None
