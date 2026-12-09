import cv2
import numpy as np

from app.services.text_remover import build_text_mask


def _balloon(dark=False):
    paper, ink = (0, 255) if dark else (255, 0)
    image = np.full((320, 320, 3), 200, dtype=np.uint8)
    cv2.ellipse(image, (160, 160), (130, 140), 0, 0, 360, (paper,) * 3, -1)
    cv2.ellipse(image, (160, 160), (130, 140), 0, 0, 360, (0 if not dark else 255,) * 3, 3)
    return image, ink


def _bubble(dark=False):
    pts = [[160 + 130 * np.cos(t), 160 + 140 * np.sin(t)] for t in np.linspace(0, 6.28, 80)]
    return {
        "bubble_id": "b0",
        "kind": "speech_bubble",
        "polygon": pts,
        "polarity": "dark" if dark else "light",
    }


def _region(x, y, w, h):
    return {
        "region_id": f"r{x}_{y}",
        "bubble_id": "b0",
        "polygon": [[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
    }


def _coverage(mask, truth):
    return float((mask[truth > 0] > 0).mean())


def test_text_outside_clipped_ocr_boxes_is_still_removed():
    image, ink = _balloon()
    truth = np.zeros(image.shape[:2], np.uint8)
    for i, ch in enumerate(["A", "B", "C", "D", "E"]):
        cv2.putText(image, ch, (140, 100 + i * 32), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (ink,) * 3, 3)
        cv2.putText(truth, ch, (140, 100 + i * 32), cv2.FONT_HERSHEY_SIMPLEX, 1.0, 255, 3)
    # OCR only reported the first two characters of the column
    regions = [_region(135, 75, 40, 70)]
    base = build_text_mask(image, regions)
    full = build_text_mask(image, regions, bubbles=[_bubble()])
    assert _coverage(full, truth) > 0.95
    assert _coverage(base, truth) < _coverage(full, truth)


def test_small_furigana_beside_a_column_is_covered():
    image, ink = _balloon()
    truth = np.zeros(image.shape[:2], np.uint8)
    cv2.putText(image, "M", (140, 140), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (ink,) * 3, 4)
    cv2.putText(image, "ru", (178, 118), cv2.FONT_HERSHEY_SIMPLEX, 0.35, (ink,) * 3, 1)
    cv2.putText(truth, "ru", (178, 118), cv2.FONT_HERSHEY_SIMPLEX, 0.35, 255, 1)
    regions = [_region(135, 105, 40, 45)]
    mask = build_text_mask(image, regions, bubbles=[_bubble()])
    assert _coverage(mask, truth) > 0.9


def test_artwork_inside_balloon_and_the_outline_are_not_masked():
    image, ink = _balloon()
    cv2.putText(image, "AB", (120, 140), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (ink,) * 3, 4)
    cv2.circle(image, (230, 250), 28, (0, 0, 0), -1)  # drawn character poking in
    artwork = np.zeros(image.shape[:2], np.uint8)
    cv2.circle(artwork, (230, 250), 28, 255, -1)
    outline = np.zeros(image.shape[:2], np.uint8)
    cv2.ellipse(outline, (160, 160), (130, 140), 0, 0, 360, 255, 3)
    mask = build_text_mask(
        image, [_region(115, 105, 90, 45)], bubbles=[_bubble()],
        protected_polygons=[_bubble()["polygon"]],
    )
    assert _coverage(mask, artwork) < 0.02
    assert _coverage(mask, outline) < 0.05
    # and the whole balloon was not simply blanked
    assert mask.astype(bool).sum() < 0.25 * 130 * 140 * np.pi


def test_white_text_on_black_balloon_is_covered():
    image, ink = _balloon(dark=True)
    truth = np.zeros(image.shape[:2], np.uint8)
    for i, ch in enumerate("XYZ"):
        cv2.putText(image, ch, (140, 110 + i * 40), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (ink,) * 3, 3)
        cv2.putText(truth, ch, (140, 110 + i * 40), cv2.FONT_HERSHEY_SIMPLEX, 1.2, 255, 3)
    mask = build_text_mask(
        image, [_region(135, 80, 45, 45)], bubbles=[_bubble(dark=True)]
    )
    assert _coverage(mask, truth) > 0.95


def test_balloon_without_ocr_regions_is_left_alone():
    image, ink = _balloon()
    cv2.putText(image, "AB", (120, 140), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (ink,) * 3, 4)
    mask = build_text_mask(image, [], bubbles=[_bubble()])
    assert int(mask.sum()) == 0


def test_figure_poking_into_balloon_is_not_inpainted_away():
    image, ink = _balloon()
    truth = np.zeros(image.shape[:2], np.uint8)
    for i, ch in enumerate("ABC"):
        cv2.putText(image, ch, (150, 95 + i * 34), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (0,) * 3, 4)
        cv2.putText(truth, ch, (150, 95 + i * 34), cv2.FONT_HERSHEY_SIMPLEX, 1.1, 255, 4)
    cv2.ellipse(image, (165, 250), (60, 45), 0, 0, 360, (0, 0, 0), -1)
    for k in range(8):  # spiky fur
        a = np.pi + k * np.pi / 8
        cv2.line(image, (165, 250), (int(165 + 75 * np.cos(a)), int(250 + 60 * np.sin(a))), (0, 0, 0), 5)
    art = np.zeros(image.shape[:2], np.uint8)
    cv2.ellipse(art, (165, 250), (60, 45), 0, 0, 360, 255, -1)
    art[truth > 0] = 0
    mask = build_text_mask(image, [_region(145, 70, 45, 170)], bubbles=[_bubble()])
    assert _coverage(mask, art) < 0.02
    assert _coverage(mask, truth) > 0.9
