from __future__ import annotations

from pydantic import BaseModel, Field


class OcrOptions(BaseModel):
    image_id: str
    language: str | None = None
    use_preprocessed: bool = False
    retry_low_confidence: bool = True
    bubble_refinement: bool = True
    region_type_detection: bool = False
    confidence_threshold: float = 0.5
    region_ids: list[str] | None = None


class ManualRegionRequest(BaseModel):
    image_id: str
    language: str | None = None
    polygon: list[list[float]] | None = None
    bbox: list[int] | None = None


class OcrCorrectionRequest(BaseModel):
    image_id: str
    region_id: str
    text: str


class OcrRegion(BaseModel):
    region_id: str
    text: str
    bbox: list[int]
    polygon: list[list[float]]
    confidence: float
    orientation: str
    language: str
    status: str
    enabled: bool = True
    preprocess_variant: str | None = None


class OcrResponse(BaseModel):
    image_id: str
    regions: list[OcrRegion]
    elapsed_ms: float
    engine: str
    language: str
    low_confidence_count: int
    warnings: list[str] = Field(default_factory=list)
    visualization_url: str | None = None
    json_url: str | None = None
