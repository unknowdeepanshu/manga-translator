from __future__ import annotations

import json
import os
import shutil
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.config import OUTPUT_DIR, UPLOAD_DIR, ensure_dirs

_lock = threading.Lock()
STATS_FILE = OUTPUT_DIR / "_stats.json"
HISTORY_FILE = OUTPUT_DIR / "_history.json"


def _atomic_write_text(path: Path, text: str) -> None:
    """Write JSON/text so an interrupted request cannot leave a partial file."""

    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temp_path.write_text(text, encoding="utf-8")
        os.replace(temp_path, path)
    finally:
        if temp_path.exists():
            try:
                temp_path.unlink()
            except OSError:
                pass


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id(prefix: str = "img") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


class LocalStore:
    def __init__(self) -> None:
        ensure_dirs()

    def image_dir(self, image_id: str) -> Path:
        path = UPLOAD_DIR / image_id
        path.mkdir(parents=True, exist_ok=True)
        return path

    def output_dir(self, image_id: str) -> Path:
        path = OUTPUT_DIR / image_id
        path.mkdir(parents=True, exist_ok=True)
        return path

    def meta_path(self, image_id: str) -> Path:
        return self.image_dir(image_id) / "meta.json"

    def save_meta(self, image_id: str, meta: dict[str, Any]) -> dict[str, Any]:
        meta = {**meta, "updated_at": utcnow()}
        path = self.meta_path(image_id)
        _atomic_write_text(path, json.dumps(meta, ensure_ascii=False, indent=2))
        return meta

    def load_meta(self, image_id: str) -> dict[str, Any]:
        path = self.meta_path(image_id)
        if not path.exists():
            raise FileNotFoundError(f"Unknown image_id: {image_id}")
        return json.loads(path.read_text(encoding="utf-8"))

    def original_path(self, image_id: str) -> Path:
        meta = self.load_meta(image_id)
        return Path(meta["original_path"])

    def save_json(self, image_id: str, name: str, payload: Any) -> Path:
        path = self.output_dir(image_id) / name
        _atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=2))
        return path

    def load_json(self, image_id: str, name: str) -> Any | None:
        path = self.output_dir(image_id) / name
        if not path.exists():
            return None
        return json.loads(path.read_text(encoding="utf-8"))

    def artifact_url(self, image_id: str, filename: str) -> str:
        return f"/files/outputs/{image_id}/{filename}"

    def upload_url(self, image_id: str, filename: str) -> str:
        return f"/files/uploads/{image_id}/{filename}"

    def list_images(self) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        if not UPLOAD_DIR.exists():
            return items
        for folder in sorted(UPLOAD_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            meta_file = folder / "meta.json"
            if meta_file.exists():
                items.append(json.loads(meta_file.read_text(encoding="utf-8")))
        return items

    def delete_image(self, image_id: str) -> None:
        for root in (UPLOAD_DIR / image_id, OUTPUT_DIR / image_id):
            if root.exists():
                shutil.rmtree(root, ignore_errors=True)
        history = self.load_history()
        history = [h for h in history if h.get("image_id") != image_id]
        self._write_history(history)

    def bump_stat(self, key: str, elapsed_ms: float | None = None) -> None:
        with _lock:
            stats = self._read_json(STATS_FILE)
            stats[key] = int(stats.get(key, 0)) + 1
            if elapsed_ms is not None:
                times = stats.setdefault("timings_ms", {})
                bucket = times.setdefault(key, {"count": 0, "total_ms": 0})
                bucket["count"] += 1
                bucket["total_ms"] += elapsed_ms
            stats["updated_at"] = utcnow()
            self._write_json(STATS_FILE, stats)

    def stats(self) -> dict[str, Any]:
        stats = self._read_json(STATS_FILE)
        timings = stats.get("timings_ms", {})
        averages = {
            name: round(val["total_ms"] / val["count"], 1) if val.get("count") else 0
            for name, val in timings.items()
        }
        return {**stats, "average_ms": averages, "image_count": len(self.list_images())}

    def append_history(self, entry: dict[str, Any]) -> dict[str, Any]:
        entry = {**entry, "id": entry.get("id") or new_id("run"), "created_at": utcnow()}
        with _lock:
            history = self.load_history()
            history.insert(0, entry)
            self._write_history(history[:200])
        return entry

    def load_history(self) -> list[dict[str, Any]]:
        return self._read_json(HISTORY_FILE) if HISTORY_FILE.exists() else []

    def _write_history(self, history: list[dict[str, Any]]) -> None:
        self._write_json(HISTORY_FILE, history)

    def _read_json(self, path: Path) -> Any:
        if not path.exists():
            return {} if path == STATS_FILE else []
        return json.loads(path.read_text(encoding="utf-8"))

    def _write_json(self, path: Path, payload: Any) -> None:
        _atomic_write_text(
            path, json.dumps(payload, ensure_ascii=False, indent=2)
        )


store = LocalStore()


def timed() -> float:
    return time.perf_counter()
