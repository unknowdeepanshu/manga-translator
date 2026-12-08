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


def test_detects_rectangular_speech_bubble_and_leaves_distant_text_unmatched():
    image = _page()
    cv2.rectangle(image, (80, 60), (260, 145), (0, 0, 0), 3)
    cv2.putText(image, "note", (110, 110), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
    inside = _region("inside", [[110, 85], [225, 85], [225, 120], [110, 120]])
    outside = _region("outside", [[380, 250], [440, 250], [440, 280], [380, 280]])

    bubbles, _ = detect_bubbles(image, [inside, outside])
    matched, warnings = match_regions_to_bubbles([inside, outside], bubbles)

    assert any(bubble["kind"] == "speech_bubble" for bubble in bubbles)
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


def test_multiple_text_regions_can_match_one_bubble_with_partial_polygon_overlap():
    bubble_polygon = [[130, 100], [240, 100], [240, 200], [130, 200]]
    bubbles = [
        {
            "bubble_id": "bub_000",
            "polygon": bubble_polygon,
            "kind": "speech_bubble",
        }
    ]
    regions = [
        _region("first", [[150, 120], [195, 120], [195, 145], [150, 145]]),
        _region("edge", [[220, 145], [260, 145], [260, 175], [220, 175]]),
    ]

    matched, warnings = match_regions_to_bubbles(regions, bubbles)

    assert all(region["bubble_id"] == "bub_000" for region in matched)
    assert bubbles[0]["matched_region_ids"] == ["first", "edge"]
    assert warnings == []


def test_detection_reports_debug_images_and_stage_diagnostics():
    image = _page()
    cv2.ellipse(image, (250, 170), (135, 85), 0, 0, 360, (0, 0, 0), 3)
    diagnostics = {}
    debug_images = {}
    region = _region("ocr_0", [[225, 150], [275, 150], [275, 190], [225, 190]])

    bubbles, _ = detect_bubbles(
        image,
        [region],
        diagnostics=diagnostics,
        debug_callback=lambda name, output: debug_images.__setitem__(name, output.shape),
    )

    assert bubbles
    assert diagnostics["connected_components"] > 0
    assert diagnostics["candidate_regions"] >= diagnostics["final_bubble_count"]
    assert diagnostics["rejected_candidates"] == sum(
        diagnostics["rejection_reasons"].values()
    )
    assert {"threshold", "connected_components", "candidate_analysis", "deduplication", "total"} <= set(
        diagnostics["stage_ms"]
    )
    assert {
        "threshold",
        "components",
        "candidate_contours",
        "final_polygons",
    } <= set(debug_images)
    assert all(shape == image.shape[:2] for shape in debug_images.values())


def test_two_bubbles_stay_independent_on_a_high_resolution_page():
    height, width = 1440, 2000
    image = np.full((height, width, 3), 255, dtype=np.uint8)
    centers = [(int(width * 0.3), int(height * 0.35)), (int(width * 0.7), int(height * 0.65))]
    regions = []
    for index, (cx, cy) in enumerate(centers):
        cv2.ellipse(
            image,
            (cx, cy),
            (int(width * 0.11), int(height * 0.09)),
            0,
            0,
            360,
            (0, 0, 0),
            5,
        )
        regions.append(
            _region(
                f"ocr_{index}",
                [
                    [cx - 50, cy - 25],
                    [cx + 50, cy - 25],
                    [cx + 50, cy + 25],
                    [cx - 50, cy + 25],
                ],
            )
        )

    bubbles, _ = detect_bubbles(image, regions)
    matched, _ = match_regions_to_bubbles(regions, bubbles)

    assert len(bubbles) == 2
    assert matched[0]["bubble_id"] != matched[1]["bubble_id"]
    assert all(bubble["kind"] == "speech_bubble" for bubble in bubbles)


def test_detects_dark_inverted_speech_bubble_with_white_text():
    image = _page()
    cv2.ellipse(image, (260, 175), (120, 75), 0, 0, 360, (18, 18, 18), -1)
    cv2.putText(image, "WHISPER", (195, 182), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (255, 255, 255), 2)
    region = {
        "region_id": "dark_0",
        "text": "WHISPER",
        "polygon": [[190, 150], [330, 150], [330, 195], [190, 195]],
    }

    bubbles, _ = detect_bubbles(image, [region], speech_bubbles_only=True)
    matched, _ = match_regions_to_bubbles([region], bubbles, image_shape=image.shape[:2])

    assert len(bubbles) == 1
    assert bubbles[0]["kind"] == "speech_bubble"
    assert bubbles[0]["polarity"] == "dark"
    assert matched[0]["bubble_id"] == bubbles[0]["bubble_id"]
    assert matched[0]["region_type"] == "speech_bubble"


def test_detects_borderless_speech_bubble_on_screentone_background():
    image = np.full((360, 520, 3), 150, dtype=np.uint8)
    cv2.ellipse(image, (260, 175), (110, 70), 0, 0, 360, (255, 255, 255), -1)
    cv2.putText(image, "hello", (215, 182), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)
    region = {
        "region_id": "tone_0",
        "text": "hello",
        "polygon": [[210, 155], [305, 155], [305, 195], [210, 195]],
    }

    bubbles, _ = detect_bubbles(image, [region], speech_bubbles_only=True)
    matched, _ = match_regions_to_bubbles([region], bubbles, image_shape=image.shape[:2])

    assert len(bubbles) == 1
    assert bubbles[0]["kind"] == "speech_bubble"
    assert matched[0]["bubble_id"] == bubbles[0]["bubble_id"]
    assert matched[0]["region_type"] == "speech_bubble"


def test_detects_broken_border_and_spiky_shout_bubbles():
    image = _page()
    # Broken-border oval (gap at bottom tail)
    cv2.ellipse(image, (150, 140), (85, 60), 0, 0, 360, (0, 0, 0), 3)
    cv2.rectangle(image, (135, 192), (165, 206), (255, 255, 255), -1)
    cv2.putText(image, "Wait!", (115, 145), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 0), 2)

    # Spiky shout polygon
    pts = np.array([
        [360, 75], [385, 110], [435, 90], [415, 135], [460, 160],
        [415, 185], [430, 230], [385, 205], [355, 245], [335, 200],
        [285, 215], [315, 170], [275, 145], [320, 125], [300, 85], [345, 110],
    ], dtype=np.int32)
    cv2.polylines(image, [pts], True, (0, 0, 0), 3)
    cv2.putText(image, "HEY!", (335, 165), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (0, 0, 0), 2)

    regions = [
        {"region_id": "broken", "text": "Wait!", "polygon": [[110, 120], [185, 120], [185, 155], [110, 155]]},
        {"region_id": "spiky", "text": "HEY!", "polygon": [[330, 140], [405, 140], [405, 175], [330, 175]]},
    ]

    bubbles, _ = detect_bubbles(image, regions, speech_bubbles_only=True)
    matched, _ = match_regions_to_bubbles(regions, bubbles, image_shape=image.shape[:2])

    assert len(bubbles) == 2
    assert all(b["kind"] == "speech_bubble" for b in bubbles)
    assert matched[0]["bubble_id"] is not None
    assert matched[1]["bubble_id"] is not None
    assert matched[0]["bubble_id"] != matched[1]["bubble_id"]


def test_excludes_page_numbers_and_sound_effects_in_speech_bubbles_only_mode():
    image = _page()
    # Real speech bubble
    cv2.ellipse(image, (240, 160), (95, 65), 0, 0, 360, (0, 0, 0), 3)
    cv2.putText(image, "Hello", (200, 165), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 0), 2)
    # Empty unknown circle (should be excluded when speech_bubbles_only=True)
    cv2.ellipse(image, (430, 160), (50, 50), 0, 0, 360, (0, 0, 0), 3)
    # Page number in a small bottom corner box
    cv2.rectangle(image, (465, 325), (505, 350), (0, 0, 0), 2)

    speech_region = {
        "region_id": "speech",
        "text": "Hello",
        "polygon": [[195, 140], [285, 140], [285, 175], [195, 175]],
    }
    page_num_region = {
        "region_id": "page_num",
        "text": "14",
        "polygon": [[470, 330], [500, 330], [500, 346], [470, 346]],
    }
    sfx_region = {
        "region_id": "sfx",
        "text": "ゴゴゴ",
        "polygon": [[30, 230], [110, 210], [125, 280], [45, 300]],
    }

    all_regions = [speech_region, page_num_region, sfx_region]
    bubbles, _ = detect_bubbles(image, all_regions, speech_bubbles_only=True)
    matched, _ = match_regions_to_bubbles(all_regions, bubbles, image_shape=image.shape[:2])

    assert len(bubbles) == 1
    assert bubbles[0]["kind"] == "speech_bubble"
    assert matched[0]["region_type"] == "speech_bubble"
    assert matched[0]["bubble_id"] == bubbles[0]["bubble_id"]
    assert matched[1]["bubble_id"] is None
    assert matched[1]["region_type"] == "page_number"
    assert matched[2]["bubble_id"] is None
    assert matched[2]["region_type"] == "sound_effect"
