from __future__ import annotations

from pydantic import BaseModel, Field


class DetectionOptions(BaseModel):
    image_id: str
    language: str = "ja"
    use_tiling: bool = True
    min_confidence: float = 0.3
    include_sfx: bool = True


class DetectionRegion(BaseModel):
    region_id: str
    polygon: list[list[float]]
    bbox: list[int]
    confidence: float
    orientation: str
    enabled: bool = True


class DetectionResponse(BaseModel):
    image_id: str
    regions: list[DetectionRegion]
    count: int
    elapsed_ms: float
    tiled: bool
    segmentation: dict | None = None
    visualization_url: str | None = None
    warnings: list[str] = Field(default_factory=list)
