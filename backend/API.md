# Koma backend API contracts

Single FastAPI service used directly by the Chrome extension and, server-side,
by the Next.js website proxy. Accounts, credits and jobs live here; there is no
second translation pipeline.

* Base path: `/api/v1`
* Auth: `Authorization: Bearer <access token>` for account endpoints.
* All image coordinates are **original-image pixels** (`coordinate_space:
  original`). Tall pages are tiled internally and mapped back, never resized.

## Translation jobs (extension + website)

### `POST /jobs`

Multipart: `images[]` (one or more files), `target_lang`.
Optional header `Idempotency-Key`.

Charges `COST_PER_IMAGE` per image, creates one job, and returns the job view.
Images are validated and persisted in upload order before charging.

### `GET /jobs/{job_id}`

```jsonc
{
  "job_id": "...",
  "status": "queued | processing | completed | completed_with_errors | failed | cancelled",
  "target_lang": "en",
  "source_lang": "ja",
  "credits_remaining": 80,
  "images": [
    {
      "image_id": "...",
      "status": "queued | preprocessing | ocr | rendering | done | failed",
      "progress": 100,
      "error": null,
      "result_url": "/jobs/<job>/results/<image>",
      "regions": [ /* region schema below */ ],
      "diagnostics": { /* per-image stage report below */ }
    }
  ],
  "error": null
}
```

**Ordering contract:** `images[]` is always in upload order. Koma maps result
images positionally, so concurrent processing must never reorder this array.

### Region schema (additive)

Legacy keys are always present and unchanged:

```jsonc
{
  "id": "ocr_000",
  "text": "Hello",            // translated text (or original when no line)
  "original_text": "こんにちは",
  "x": 10, "y": 20, "width": 100, "height": 40,
  "font_size": 14
}
```

Additionally preserved (never invented, never dropped when present):

```jsonc
{
  "bbox": [10, 20, 100, 40],
  "polygon": [[10,20],[110,20],[110,60],[10,60]],
  "confidence": 0.91,
  "source_language": "Japanese",
  "source_language_code": "ja",
  "region_type": "speech_bubble | narration_box | sound_effect | floating_text | unknown",
  "bubble_id": "bub_000",
  "bubble_type": "speech_bubble",
  "orientation": "horizontal | vertical | rotated",
  "reading_direction": "left-to-right | right-to-left | top-to-bottom | unknown",
  "enabled": true,
  "status": "ok | low_confidence | manual | failed",
  "warnings": [],
  "translated_text": "Hello"
}
```

Disabled regions are returned with `enabled: false` instead of being silently
removed. The extension overlay already skips `enabled === false`.

### Per-image diagnostics

```jsonc
{
  "image_id": "...",
  "coordinate_space": "original",
  "image_size": {"width": 900, "height": 16000},
  "segmentation": { "applied": true, "count": 5, "overlap": 256, "...": "..." },
  "statuses": {
    "ocr": "detected | zero_detections | not_run | failed",
    "bubbles": "detected | zero_detections | not_run | failed",
    "translation": "detected | zero_detections | not_run | failed",
    "text_removal": "ok | skipped | error",
    "render": "ok | skipped | error"
  },
  "stage_status": { "ocr": "ok", "...": "..." },
  "ocr": {"region_count": 12, "enabled_region_count": 12, "...": "..."},
  "bubbles": {"bubble_count": 8, "matched_region_count": 8, "segmentation": { }},
  "translation": {"line_count": 12, "provider": "mock"},
  "text_removal": {"status": "ok", "mask_pixels": 1234, "method": "telea", "restoration_status": "clean"},
  "render": {"overflow_count": 0, "final_url": "..."},
  "errors": [{"stage": "bubbles", "error": "..."}],
  "partial": false,
  "warnings": []
}
```

`not_run` (stage skipped/absent), `zero_detections` (ran, found nothing) and
`failed` are deliberately distinct. An image is only `done` when `ocr`,
`translation` and `render` all ran without errors; a non-critical stage error
(`bubbles`, `panels`, `text_removal`) makes the job
`completed_with_errors` but keeps the image and its diagnostics.

## Other endpoints

* `POST /jobs/{job_id}/cancel` – idempotent; refunds unfinished images once.
* `POST /jobs/{job_id}/retry` – new job for failed images only.
* `GET /jobs/{job_id}/results/{image_id}` – cleaned/render PNG bytes.
* `GET /me`, `GET /credits/estimate`, `POST /credits/topup`,
  `GET /credits/history`.
* Auth: `POST /auth/register|login|refresh|logout`.

## Independent primary/workbench API

Untouched and still available (`/detection`, `/ocr`, `/bubbles/detect`,
`/bubbles/update`, `/panels`, `/translate`, `/text-removal`, `/render`,
`/process`). Its OCR response uses `text_regions` with `position`, `style`,
`reading_direction`, etc. `map_ocr_payload()` and the job API now share the
region-type/reading-direction/language normalization helpers in
`app/services/region_normalization.py`.

### Speech-bubble filtering

`speech_bubbles_only` defaults to **false** everywhere (`/process`,
`/bubbles/detect`, `/bubbles/update`). Non-speech lettering (SFX, captions,
free text) is kept and processed by default. Passing `speech_bubbles_only:
true` explicitly disables regions without a reliable speech-bubble match
(`enabled: false`), and downstream stages then skip them.

## Tall images

`MAX_PROCESSING_SIDE` (default 4000) is the OCR model input cap.
`plan_vertical_segments()` splits taller pages into full-width, overlapping
segments (`IMAGE_SEGMENT_OVERLAP`, default 256). OCR, language detection,
bubble detection, text removal and rendering all keep the original page size
and coordinates:

* `recognize_image_segmented()` / `detect_image_segmented()` – OCR/detection.
* `detect_bubbles_segmented()` – bubble geometry per segment, merged with
  `merge_segment_bubbles()`.
* Text removal builds a full-page mask but inpaints per connected component.
* Rendering/compositing operates on the original-size image.

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `MAX_PROCESSING_SIDE` | `4000` | Max height passed to the OCR model |
| `IMAGE_SEGMENT_OVERLAP` | `256` | Overlap between vertical segments |
| `IMAGE_SEGMENT_ENABLED` | `true` | Tile tall pages |
| `IMAGE_SEGMENT_CONCURRENCY` | `1` | Segment workers |
| `JOB_IMAGE_CONCURRENCY` | `2` | Images of one job processed in parallel |

## Running and testing

```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8001

# full suite
.\.venv\Scripts\python.exe -m pytest -q

# regression suites for this work
.\.venv\Scripts\python.exe -m pytest tests/test_job_pipeline_integrity.py tests/test_accounts_jobs.py tests/test_image_segments.py tests/test_tall_page_ocr_api.py -q

# optional real end-to-end check (cached PaddleOCR models, ~1-2 min):
# builds a 900x8000 page from someMangaImages and runs it through /jobs.
.\.venv\Scripts\python.exe tests/_manual_tall_e2e.py
```

Extension typecheck: `cd koma && .\node_modules\.bin\tsc.cmd --noEmit`.
