import cv2
import numpy as np

from app.services.text_remover import build_text_mask, bubble_fill_hints, remove_text


def _balloon(color, text_color):
    image = np.full((200, 300, 3), 120, dtype=np.uint8)  # grey artwork behind
    cv2.ellipse(image, (150, 100), (110, 80), 0, 0, 360, (int(color),) * 3, -1)
    cv2.ellipse(image, (150, 100), (110, 80), 0, 0, 360, (0, 0, 0), 3)
    cv2.putText(image, "AB", (118, 112), cv2.FONT_HERSHEY_SIMPLEX, 1.6, (int(text_color),) * 3, 4)
    region = {"region_id": "r", "polygon": [[110, 70], [195, 70], [195, 125], [110, 125]]}
    outline = [[40 + 110 * np.cos(t) + 110, 100 + 80 * np.sin(t)] for t in np.linspace(0, 6.28, 60)]
    bubble = {"bubble_id": "b", "kind": "speech_bubble", "polygon": [[150 + 110 * np.cos(t), 100 + 80 * np.sin(t)] for t in np.linspace(0, 6.28, 60)]}
    return image, region, bubble


def test_outline_guard_does_not_leave_lettering_behind():
    image, region, bubble = _balloon(250, 0)
    # a deliberately tight, slightly wrong outline cutting through the text
    bubble["polygon"] = [[140, 70], [160, 70], [160, 125], [140, 125]]
    mask = build_text_mask(image, [region], protected_polygons=[bubble["polygon"]])
    unguarded = build_text_mask(image, [region])
    assert int(mask.sum()) == int(unguarded.sum())


def test_white_balloon_is_filled_with_balloon_paper_not_artwork():
    image, region, bubble = _balloon(250, 0)
    mask = build_text_mask(image, [region])
    hints = bubble_fill_hints(image, [bubble], [region])
    out, _ = remove_text(image, mask, fill_hints=hints)
    patch = out[75:122, 112:192]
    assert patch.mean() > 235


def test_black_balloon_with_white_text_is_filled_black():
    image, region, bubble = _balloon(10, 255)
    bubble["polarity"] = "dark"
    mask = build_text_mask(image, [region])
    hints = bubble_fill_hints(image, [bubble], [region])
    out, _ = remove_text(image, mask, fill_hints=hints)
    assert out[75:122, 112:192].mean() < 40
