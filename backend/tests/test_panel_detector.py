from __future__ import annotations

import numpy as np
import cv2

from app.services.panel_detector import classify_region_layout, detect_panels, match_regions_to_panels


def _page_with_two_panels():
    # white page with black panel frames/gutters
    img = np.full((600, 400, 3), 255, dtype=np.uint8)
    # left/top panel
    cv2.rectangle(img, (20, 20), (220, 280), (0, 0, 0), 3)
    # right/top panel
    cv2.rectangle(img, (240, 20), (380, 280), (0, 0, 0), 3)
    # bottom full-width panel
    cv2.rectangle(img, (20, 320), (380, 580), (0, 0, 0), 3)
    return img


def test_detect_panels_finds_multiple_panels():
    image = _page_with_two_panels()
    panels, warnings = detect_panels(image)

    assert len(panels) == 3
    assert all(panel["panel_id"].startswith("panel_") for panel in panels)
    assert all(len(panel["polygon"]) >= 4 for panel in panels)
    assert all(panel["bbox"][2] > 0 and panel["bbox"][3] > 0 for panel in panels)
    # reading order: right panel, left panel, then bottom panel
    assert panels[0]["bbox"][0] > panels[1]["bbox"][0]
    assert panels[2]["bbox"][1] > panels[0]["bbox"][1]
    assert warnings == [] or isinstance(warnings, list)


def test_match_regions_to_panels_uses_containment():
    image = _page_with_two_panels()
    panels, _ = detect_panels(image)
    regions = [
        {"region_id": "r1", "bbox": [260, 50, 40, 80], "polygon": [[260,50],[300,50],[300,130],[260,130]]},
        {"region_id": "r2", "bbox": [40, 60, 30, 60], "polygon": [[40,60],[70,60],[70,120],[40,120]]},
        {"region_id": "r3", "bbox": [100, 350, 40, 60], "polygon": [[100,350],[140,350],[140,410],[100,410]]},
    ]
    matched, warnings = match_regions_to_panels(regions, panels)

    assert matched[0]["panel_id"] == panels[0]["panel_id"]
    assert matched[1]["panel_id"] == panels[1]["panel_id"]
    assert matched[2]["panel_id"] == panels[2]["panel_id"]
    assert matched[0]["region_id"] in panels[0]["ocr_region_ids"]
    assert warnings == []


def test_match_regions_without_panel_stays_unmatched():
    image = _page_with_two_panels()
    panels, _ = detect_panels(image)
    regions = [{"region_id": "outside", "bbox": [0, 0, 5, 5], "polygon": [[0,0],[5,0],[5,5],[0,5]]}]
    matched, warnings = match_regions_to_panels(regions, panels)
    assert matched[0]["panel_id"] is None
    assert any("could not be reliably associated" in w for w in warnings)


def test_classify_region_layout_floating_text_without_bubble():
    layout, semantic = classify_region_layout({"panel_id": "panel_001", "bubble_id": None})
    assert layout == "floating_text"
    assert semantic == "unknown"  # must not guess dialogue/monologue


def test_classify_region_layout_bubble_types():
    assert classify_region_layout({"bubble_id": "b1", "bubble_type": "speech_bubble"})[0] == "speech_bubble"
    assert classify_region_layout({"bubble_id": "b2", "bubble_type": "narration_box"}) == ("narration_box", "narration")
    assert classify_region_layout({"bubble_id": "b3", "bubble_type": "sound_effect"}) == ("sound_effect", "sound_effect")


def test_detect_panels_returns_warning_when_none_found():
    image = np.full((200, 200, 3), 255, dtype=np.uint8)
    panels, warnings = detect_panels(image)
    assert panels == []
    assert warnings


def test_detect_panels_full_width_horizontal_bands():
    image = np.full((600, 400, 3), 255, dtype=np.uint8)
    for y in (120, 300):
        cv2.line(image, (0, y), (399, y), (0, 0, 0), 3)
    panels, warnings = detect_panels(image)

    assert len(panels) == 3
    assert warnings == []
    assert all(panel["bbox"][2] > 400 * 0.8 for panel in panels)
    tops = [panel["bbox"][1] for panel in panels]
    assert tops == sorted(tops)


def test_apply_panel_overrides_reassigns_and_unassigns():
    from app.api.panels import _apply_panel_overrides

    regions = [
        {"region_id": "r1", "panel_id": "panel_000"},
        {"region_id": "r2", "panel_id": "panel_000"},
        {"region_id": "r3", "panel_id": "panel_001"},
    ]
    panels = [
        {"panel_id": "panel_000", "ocr_region_ids": []},
        {"panel_id": "panel_001", "ocr_region_ids": []},
    ]

    result = _apply_panel_overrides(regions, panels, {"r1": "panel_001", "r2": None})

    assert result[0]["panel_id"] == "panel_001"
    assert result[1]["panel_id"] is None
    assert result[2]["panel_id"] == "panel_001"
    assert panels[1]["ocr_region_ids"] == ["r1", "r3"]
    assert panels[0]["ocr_region_ids"] == []
