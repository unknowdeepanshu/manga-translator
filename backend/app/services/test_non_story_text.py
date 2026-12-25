"""Branding / watermark / SFX exclusion on synthetic pages.

These use drawn shapes (not real manga) so they check the decision logic, not
OCR quality.  The region text is supplied directly, as PaddleOCR would return it.
"""
import cv2
import numpy as np

from app.services.non_story_text import classify_story_regions
from app.services.regions.region_policy import classify_region as policy

W, H = 800, 1600


def page(seed=1):
    rng = np.random.default_rng(seed)
    img = rng.integers(60, 190, (H, W, 3), dtype=np.uint8)  # busy "artwork"
    return cv2.GaussianBlur(img, (0, 0), 1.5)


def region(text, x, y, w, h, rid="r", angle=0.0, conf=0.95):
    rect = ((x + w / 2, y + h / 2), (w, h), angle)
    poly = cv2.boxPoints(rect).tolist()
    return {"region_id": rid, "text": text, "confidence": conf, "bbox": [int(x), int(y), int(w), int(h)],
            "polygon": poly, "enabled": True}


def balloon(img, x, y, w, h, text):
    cv2.ellipse(img, (x + w // 2, y + h // 2), (w // 2 + 25, h // 2 + 25), 0, 0, 360, (255, 255, 255), -1)
    cv2.putText(img, text, (x, y + h - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 2)


def run(regions, img):
    return {r["region_id"] for r in classify_story_regions(regions, img, W, H)}


def test_dialogue_in_balloon_is_kept():
    img = page()
    balloon(img, 200, 700, 300, 40, "I cannot believe it")
    r = [region("I cannot believe it", 200, 700, 300, 40)]
    assert run(r, img) == set() and r[0]["enabled"] is True


def test_short_dialogue_is_not_mistaken_for_sfx():
    img = page()
    balloon(img, 300, 500, 90, 40, "Yes!")
    r = [region("Yes!", 300, 500, 90, 40), ]
    assert run(r, img) == set()


def test_top_banner_url_is_branding_any_site():
    for url in ("Read at EXAMPLE.ORG", "www.otherscans.com", "visit mangasite.net"):
        img = page()
        img[0:120] = (40, 60, 160)
        cv2.putText(img, url, (60, 70), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 255), 2)
        r = [region(url, 60, 40, 500, 40)]
        assert run(r, img) == {"r"}, url
        assert r[0]["region_type"] == "watermark" and r[0]["enabled"] is False


def test_narration_near_top_edge_is_kept():
    img = page()
    img[20:110, 100:700] = (235, 235, 235)
    cv2.putText(img, "Three years earlier", (130, 75), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
    r = [region("Three years earlier", 130, 45, 360, 40)]
    assert run(r, img) == set()


def test_repeated_low_contrast_watermark_is_excluded():
    img = page()
    r = []
    for i, y in enumerate((300, 900)):
        cv2.putText(img, "SCANSITE", (250, y + 30), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (150, 150, 150), 3)
        r.append(region("SCANSITE", 250, y, 280, 40, rid=f"w{i}"))
    assert run(r, img) == {"w0", "w1"}


def test_large_tilted_sfx_over_artwork_is_excluded():
    img = page()
    r = [region("ドドド", 250, 800, 320, 140, angle=30)]
    assert run(r, img) == {"r"}
    assert r[0]["region_type"] == "sound_effect" and r[0]["enabled"] is False


def test_large_text_inside_balloon_is_story_text():
    img = page()
    balloon(img, 220, 700, 340, 120, "ドン")
    r = [region("ドン", 280, 730, 200, 90)]
    assert run(r, img) == set()


def test_plain_floating_dialogue_is_kept():
    img = page()
    r = [region("Wait for me", 300, 900, 180, 28)]
    assert run(r, img) == set()


def test_page_with_only_excluded_regions_does_not_raise_and_policy_blocks_them():
    img = page()
    img[0:120] = (40, 60, 160)
    r = [region("www.example.com", 60, 40, 400, 40, rid="a"), region("ドドド", 250, 800, 320, 140, rid="b", angle=30)]
    assert run(r, img) == {"a", "b"}
    for reg in r:
        p = policy(reg, W, H)
        assert not p["translation_eligible"] and not p["removal_eligible"]


def test_user_selection_overrides_automatic_exclusion():
    img = page()
    r = [region("ドドド", 250, 800, 320, 140, angle=30)]
    r[0]["user_selected"] = True
    assert run(r, img) == set() and r[0]["enabled"] is True
