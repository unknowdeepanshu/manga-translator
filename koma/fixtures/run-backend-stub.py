"""E2E-only backend runner: patches the pipeline with a deterministic test
double (tests/fixtures only — never shipped in backend/)."""
import os
import sys
import tempfile
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="koma-e2e-")
os.environ["KOMA_DB_PATH"] = str(Path(TMP) / "e2e.db")
os.environ["KOMA_STORAGE_DIR"] = str(Path(TMP) / "files")
os.environ["KOMA_DEV_SECRET"] = "e2e-secret"
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from PIL import Image  # noqa: E402
from app import main, pipeline  # noqa: E402


def fake_process(input_path, output_path, target_lang, progress=lambda s, p: None):
    img = Image.open(input_path).convert("RGB")
    img.save(output_path, format="PNG")
    progress("rendering", 100)
    return {
        "source_lang": "ja",
        "regions": [{
            "id": "region-0", "text": "Translated text",
            "x": 20, "y": 20, "width": 200, "height": 40, "font_size": 20,
        }],
    }


pipeline.process_image = fake_process

import uvicorn  # noqa: E402

port = int(os.environ.get("KOMA_E2E_PORT", "8000"))
uvicorn.run(main.app, host="127.0.0.1", port=port, log_level="warning")
