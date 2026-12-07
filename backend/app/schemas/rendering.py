from __future__ import annotations

from pydantic import BaseModel, Field


class RenderRequest(BaseModel):
    image_id: str
    font_family: str | None = None
    target_language: str | None = None
    source_language: str | None = None
    writing_mode: str = "auto"
    text_direction: str = "auto"
    placement_strategy: str = "auto"  # auto|bubble_based|panel_based|original_region_based
    merge_bubble_regions: bool = True
    min_font_size: int = 10
    max_font_size: int = 42
    font_size: int | None = None
    line_spacing: float = 1.15
    align: str = "center"
    valign: str = "middle"
    padding: int = 8
    text_color: str = "#111111"
    stroke_color: str | None = None
    stroke_width: int = 0
    use_removed_image: bool = True


class RegionRenderResult(BaseModel):
    region_id: str
    region_ids: list[str] = Field(default_factory=list)
    bubble_id: str | None = None
    panel_id: str | None = None
    bubble_type: str | None = None
    layout_type: str | None = None
    semantic_type: str | None = None
    placement_strategy: str | None = None
    text: str | None = None
    fitted_font_size: int
    overflow: bool
    lines: list[str]
    line_count: int = 0
    bbox: list[int]
    bubble_bbox: list[int] | None = None
    panel_bbox: list[int] | None = None
    interior_polygon: list[list[float]] | None = None
    font_family: str | None = None
    script: str | None = None
    writing_mode: str | None = None
    text_direction: str | None = None
    direction_source: str | None = None
    merged_regions: bool = False
    available_height: int | None = None
    required_height: int | None = None
    available_width: int | None = None
    required_width: int | None = None
    warnings: list[str] = Field(default_factory=list)


class RenderResponse(BaseModel):
    image_id: str
    final_url: str
    preview_url: str | None = None
    target_language: str | None = None
    source_language: str | None = None
    writing_mode: str | None = None
    text_direction: str | None = None
    overflow_count: int
    regions: list[RegionRenderResult]
    elapsed_ms: float
    warnings: list[str] = Field(default_factory=list)
    fonts: list[str] = Field(default_factory=list)
