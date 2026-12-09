import cv2
import numpy as np

from app.services.bubble_detector import detect_bubbles, match_regions_to_bubbles


def _region(region_id, x, y, w, h, text=""):
    return {
        "region_id": region_id,
        "polygon": [[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
        "text": text,
    }


def _text_lines(image, x, y, w, h):
    for row in range(3):
        cv2.line(image, (x, y + 8 + row * 14), (x + w, y + 8 + row * 14), (0, 0, 0), 3)


def test_balloon_with_outline_gap_does_not_leak_into_white_page():
    image = np.full((400, 600, 3), 255, dtype=np.uint8)
    cv2.ellipse(image, (300, 200), (110, 80), 0, 20, 335, (0, 0, 0), 3)  # open outline
    _text_lines(image, 240, 160, 120, 40)
    regions = [_region("r0", 240, 160, 120, 46)]

    bubbles, _ = detect_bubbles(image, regions)

    assert bubbles, "balloon should still be found"
    for bubble in bubbles:
        assert bubble["bbox"][2] * bubble["bbox"][3] < 0.25 * 400 * 600


def test_text_in_open_white_space_is_not_a_bubble():
    image = np.full((400, 600, 3), 255, dtype=np.uint8)
    _text_lines(image, 100, 100, 150, 40)
    regions = [_region("r0", 100, 100, 150, 46)]

    bubbles, _ = detect_bubbles(image, regions, speech_bubbles_only=True)

    assert not [b for b in bubbles if b["kind"] == "speech_bubble"]


def test_adjacent_balloons_stay_separate():
    image = np.full((300, 600, 3), 255, dtype=np.uint8)
    cv2.ellipse(image, (150, 150), (95, 100), 0, 0, 360, (0, 0, 0), 3)
    cv2.ellipse(image, (350, 150), (95, 100), 0, 0, 360, (0, 0, 0), 3)
    _text_lines(image, 110, 120, 80, 40)
    _text_lines(image, 310, 120, 80, 40)
    regions = [_region("a", 110, 120, 80, 46), _region("b", 310, 120, 80, 46)]

    bubbles, _ = detect_bubbles(image, regions)
    matched, _ = match_regions_to_bubbles(regions, bubbles)

    ids = {m["region_id"]: m.get("bubble_id") for m in matched}
    assert ids["a"] and ids["b"] and ids["a"] != ids["b"]


def test_page_number_in_gutter_is_not_dialogue():
    image = np.full((600, 400, 3), 255, dtype=np.uint8)
    image[250:350, :] = 0  # black gutter in the middle of the page
    cv2.putText(image, "10", (180, 310), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2)
    regions = [_region("n", 178, 294, 26, 20, "10")]

    matched, _ = match_regions_to_bubbles(
        regions, [], image_shape=image.shape[:2], image_bgr=image
    )

    assert matched[0]["region_type"] == "page_number"
