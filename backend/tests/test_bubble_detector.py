import cv2
import numpy as np

from app.services.bubble_detector import detect_bubbles, match_regions_to_bubbles


def _page():
    return np.full((360, 520, 3), 255, dtype=np.uint8)


def _region(region_id, polygon):
    return {"region_id": region_id, "polygon": polygon}


def test_detects_oval_speech_bubble_and_matches_text_polygon():
    image = _page()
    cv2.ellipse(image, (250, 170), (135, 85), 0, 0, 360, (0, 0, 0), 3)
    cv2.putText(image, "hello", (190, 175), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
    regions = [_region("ocr_0", [[190, 140], [310, 140], [310, 185], [190, 185]])]

    bubbles, _ = detect_bubbles(image, regions)
    matched, _ = match_regions_to_bubbles(regions, bubbles)

    assert bubbles
    assert bubbles[0]["kind"] == "speech_bubble"
    assert bubbles[0]["confidence_basis"] == "closed_contour_geometry"
    assert matched[0]["bubble_id"] == bubbles[0]["bubble_id"]
    assert 0 < matched[0]["matching_confidence"] <= 1
    assert matched[0]["region_type"] == "speech_bubble"


def test_detects_rectangular_narration_box_and_leaves_distant_text_unmatched():
    image = _page()
    cv2.rectangle(image, (80, 60), (260, 145), (0, 0, 0), 3)
    cv2.putText(image, "note", (110, 110), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
    inside = _region("inside", [[110, 85], [225, 85], [225, 120], [110, 120]])
    outside = _region("outside", [[380, 250], [440, 250], [440, 280], [380, 280]])

    bubbles, _ = detect_bubbles(image, [inside, outside])
    matched, warnings = match_regions_to_bubbles([inside, outside], bubbles)

    assert any(bubble["kind"] == "narration_box" for bubble in bubbles)
    assert matched[0]["bubble_id"] is not None
    assert matched[1]["bubble_id"] is None
    assert matched[1]["region_type"] == "unknown"
    assert warnings


def test_multiple_nearby_bubbles_remain_separate_and_character_lines_are_not_regions():
    image = _page()
    cv2.ellipse(image, (165, 115), (75, 58), 0, 0, 360, (0, 0, 0), 3)
    cv2.ellipse(image, (330, 115), (75, 58), 0, 0, 360, (0, 0, 0), 3)
    cv2.line(image, (40, 260), (160, 220), (0, 0, 0), 2)
    cv2.line(image, (40, 280), (155, 320), (0, 0, 0), 2)
    regions = [
        _region("left", [[130, 100], [200, 100], [200, 130], [130, 130]]),
        _region("right", [[295, 100], [365, 100], [365, 130], [295, 130]]),
    ]

    bubbles, _ = detect_bubbles(image, regions)
    matched, _ = match_regions_to_bubbles(regions, bubbles)

    assert len(bubbles) == 2
    assert matched[0]["bubble_id"] != matched[1]["bubble_id"]


def test_vertical_text_matches_curved_bubble_without_bbox_only_assignment():
    image = _page()
    cv2.ellipse(image, (260, 175), (100, 135), 0, 0, 360, (0, 0, 0), 3)
    for y in (135, 165, 195):
        cv2.line(image, (255, y), (265, y + 10), (0, 0, 0), 2)
    region = _region("vertical", [[245, 125], [275, 125], [275, 220], [245, 220]])

    bubbles, _ = detect_bubbles(image, [region])
    matched, _ = match_regions_to_bubbles([region], bubbles)

    assert bubbles
    assert matched[0]["bubble_id"] == bubbles[0]["bubble_id"]
    assert matched[0]["center_inside"] is True
    assert matched[0]["intersection_over_text"] > 0.75


def test_unclosed_artwork_and_free_text_are_not_fabricated_as_bubbles():
    image = _page()
    cv2.line(image, (100, 100), (180, 130), (0, 0, 0), 3)
    cv2.line(image, (100, 130), (180, 100), (0, 0, 0), 3)
    region = _region("free_text", [[300, 150], [370, 150], [370, 180], [300, 180]])

    bubbles, _ = detect_bubbles(image, [region])
    matched, _ = match_regions_to_bubbles([region], bubbles)

    assert bubbles == []
    assert matched[0]["bubble_id"] is None
    assert matched[0]["matching_confidence"] is None


def test_closed_artwork_without_ocr_support_is_not_classified_as_a_dialogue_bubble():
    image = _page()
    cv2.ellipse(image, (260, 175), (100, 75), 0, 0, 360, (0, 0, 0), 3)

    bubbles, warnings = detect_bubbles(image)

    assert bubbles
    assert all(bubble["kind"] == "unknown" for bubble in bubbles)
    assert all(bubble["confidence_basis"] == "closed_contour_geometry" for bubble in bubbles)
    assert warnings
