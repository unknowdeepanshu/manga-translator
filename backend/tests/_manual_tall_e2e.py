"""Manual end-to-end check: a real 900x8000 page through /jobs + /process.

Uses the cached PaddleOCR models and the mock translator.  Not part of the
pytest suite (slow); run explicitly from the backend directory.
"""

from __future__ import annotations

import json
import os
import sys
import time
from io import BytesIO

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, os.getcwd())

from app import config  # noqa: E402
from app.main import app  # noqa: E402
from app.services import account_store as store  # noqa: E402
from app.storage.local_storage import store as file_store  # noqa: E402

TARGET_HEIGHT = 8000
WIDTH = 900
SOURCE = r"..\someMangaImages\frieren-before-japanese.webp"


def build_tall_png() -> bytes:
    src = Image.open(SOURCE).convert("RGB")
    scale = WIDTH / src.width
    src = src.resize((WIDTH, max(1, int(src.height * scale))), Image.LANCZOS)
    canvas = Image.new("RGB", (WIDTH, TARGET_HEIGHT), (255, 255, 255))
    y = 0
    while y < TARGET_HEIGHT:
        canvas.paste(src, (0, y))
        y += src.height
    buf = BytesIO()
    canvas.save(buf, format="PNG")
    return buf.getvalue()


def main() -> int:
    png = build_tall_png()
    print(f"input bytes={len(png)}")

    with TestClient(app) as client:
        res = client.post(
            "/api/v1/auth/register",
            json={
                "email": f"tall-e2e-{int(time.time())}@example.com",
                "password": "password123",
            },
        )
        assert res.status_code == 200, res.text
        token = res.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        res = client.post(
            "/api/v1/jobs",
            files={"images": ("tall.png", png, "image/png")},
            data={"target_lang": "en"},
            headers=headers,
        )
        assert res.status_code == 200, res.text
        job_id = res.json()["job_id"]
        print("job", job_id)

        deadline = time.time() + 900
        job = None
        while time.time() < deadline:
            job = client.get(f"/api/v1/jobs/{job_id}", headers=headers).json()
            if job["status"] in (
                "completed",
                "completed_with_errors",
                "failed",
                "cancelled",
            ):
                break
            time.sleep(3)
        assert job is not None
        print("status:", job["status"])
        image = job["images"][0]
        print("image status:", image["status"])
        print("diagnostics:", json.dumps(image.get("diagnostics"), indent=2)[:4000])
        regions = image.get("regions") or []
        print("region count:", len(regions))
        if regions:
            print("region keys:", sorted(regions[0]))
            print("first region:", json.dumps(regions[0], ensure_ascii=True)[:500])

        backend_id = next(
            im["backend_image_id"]
            for im in store.job_images(job_id)
            if im["id"] == image["image_id"]
        )
        ocr = file_store.load_json(backend_id, "ocr.json") or {}
        bubbles = file_store.load_json(backend_id, "bubbles.json") or {}
        print(
            "ocr dims:",
            ocr.get("image_width"),
            ocr.get("image_height"),
            "coordinate_space:",
            ocr.get("coordinate_space"),
        )
        print("segmentation:", json.dumps(ocr.get("segmentation"))[:1000])
        bubble_seg = (bubbles.get("diagnostics") or {}).get("segmentation")
        print("bubble segmentation:", json.dumps(bubble_seg)[:1000])
        out = file_store.output_dir(backend_id)
        for name in ("removed.png", "final.png"):
            path = out / name
            print(name, path.exists(), Image.open(path).size if path.exists() else None)

        assert image["status"] == "done", image.get("error")
        assert ocr.get("image_height") == TARGET_HEIGHT
        assert ocr.get("image_width") == WIDTH
        assert (ocr.get("segmentation") or {}).get("applied") is True
        assert (ocr.get("segmentation") or {}).get("count", 0) > 1
        assert Image.open(out / "removed.png").size == (WIDTH, TARGET_HEIGHT)
        assert Image.open(out / "final.png").size == (WIDTH, TARGET_HEIGHT)
        assert regions, "no regions returned to the extension"
        for key in (
            "id",
            "text",
            "original_text",
            "x",
            "y",
            "width",
            "height",
            "font_size",
            "polygon",
            "bbox",
            "confidence",
            "region_type",
            "orientation",
            "reading_direction",
            "enabled",
        ):
            assert key in regions[0], key
        print("OK: real tall-page pipeline preserved original size and metadata")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
