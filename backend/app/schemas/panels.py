from __future__ import annotations

from pydantic import BaseModel, Field


class Panel(BaseModel):
    panel_id: str
    polygon: list[list[float]]
    bbox: list[int] = Field(default_factory=list)
    bounding_box: list[int] = Field(default_factory=list)
    confidence: float | None = None
    ocr_region_ids: list[str] = Field(default_factory=list)
    source: str | None = None


class PanelDetectionResponse(BaseModel):
    image_id: str
    panels: list[Panel]
    regions: list[dict] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    elapsed_ms: float = 0
    visualization_url: str | None = None
