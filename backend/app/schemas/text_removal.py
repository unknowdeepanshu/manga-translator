from __future__ import annotations

from pydantic import BaseModel, Field


class TextRemovalRequest(BaseModel):
    image_id: str
    region_ids: list[str] | None = None
    expand_px: int = Field(default=4, ge=0, le=32)
    method: str = "telea"
    inpaint_radius: int = Field(default=3, ge=1, le=25)
    adaptive_expansion: bool = True
    protect_bubble_boundaries: bool = True
    compare_methods: bool = True


class TextRemovalResponse(BaseModel):
    image_id: str
    method: str
    requested_method: str | None = None
    method_status: str | None = None
    fallback_reason: str | None = None
    restoration_status: str | None = None
    expand_px: int
    adaptive_expansion: bool = True
    protect_bubble_boundaries: bool = True
    mask_url: str
    mask_overlay_url: str | None = None
    removed_url: str
    original_url: str
    elapsed_ms: float
    warnings: list[str] = Field(default_factory=list)
    mask_polarity: str = "white_remove_black_preserve"
    mask_width: int | None = None
    mask_height: int | None = None
    mask_pixels: int | None = None
    mask_coverage: float | None = None
    compare_methods: bool = True
    comparison: list[dict] = Field(default_factory=list)
    recommended_method: str | None = None
    diagnostics: list[dict] = Field(default_factory=list)
    region_diagnostics: list[dict] = Field(default_factory=list)
