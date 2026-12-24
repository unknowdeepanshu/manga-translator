# AI Manga / Manhwa / Manhua Translator (Local Test Bench)

Local testing environment for comic translation: upload a page, inspect every pipeline stage, and compare intermediate images and JSON. This is **not** a production SaaS (no auth, payments, or cloud DB).

> [!IMPORTANT]
>
> ## AI agent handoff — read before making changes
>
> **Understand the existing pipeline before editing.** This repository is a local manga/manhwa/manhua translation workbench, not a greenfield project. Keep its FastAPI + OpenCV/PaddleOCR backend and React + Vite + TypeScript frontend; extend the existing stages and API contracts instead of creating parallel pipelines.
>
> **Architecture**
>
> - `backend/app/main.py` mounts the `/api/v1` FastAPI routers and serves local upload/output artifacts.
> - Backend routes live in `backend/app/api/`; processing logic is in `backend/app/services/`; request/response models are in `backend/app/schemas/`; local persistence is in `backend/app/storage/local_storage.py`.
> - `backend/app/api/processing.py` orchestrates the pipeline: preprocessing (optional), text detection, OCR, bubble detection, translation, text removal, and rendering. Individual stages also have their own endpoints.
> - `frontend/src/App.tsx` defines the dashboard routes and shared workbench state. Stage pages are in `frontend/src/pages/`; HTTP calls and the backend base URL are in `frontend/src/services/api.ts`; shared API types are in `frontend/src/types/api.ts`; styling is in `frontend/src/App.css`.
> - Images and JSON artifacts are stored locally under `backend/uploads/` and `backend/outputs/`. Keep the original upload unchanged.
>
> **Current implementation context**
>
> - OCR uses PaddleOCR. Auto-language detection compares the supported Japanese, Korean, Chinese, and English OCR options.
> - Bubble detection is a conservative OpenCV closed-contour heuristic, not a trained bubble model. It returns evidence-based geometry scores (not calibrated probabilities), matches OCR polygons using containment/intersection, and leaves uncertain matches unknown. Manual boundary/type edits are supported in the dashboard.
> - Text removal creates a binary white-remove/black-preserve mask from dark/light ink inside OCR polygons, bounds expansion based on text strokes, nearby regions, and nearby artwork, and can protect detected bubble outlines. OpenCV Telea and Navier–Stokes are supported; LaMa is optional. Removal writes separate mask/restored artifacts and must not overwrite the source image.
> - OCR polygons used by downstream processing are in original-image coordinates, including when OCR ran on a preprocessed image.
> - Bubble, matching, geometry, mask, and inpainting tests use generated synthetic images. Do not treat them as proof of quality on real manga pages; validate on representative images when available.
>
> **Before changing code**
>
> 1. Read the relevant route, service, schema, frontend caller, and tests to trace the existing request/response shape end to end.
> 2. Check the current worktree and preserve unrelated user changes. Make a focused change and update directly related tests/docs.
> 3. Run focused backend tests with `backend\.venv\Scripts\python.exe -m pytest ...`; run `npm run build` and `npm run lint` from `frontend/` for frontend changes.
> 4. Never put API keys in source or frontend configuration. Use `backend/.env` locally, do not print or commit it, and do not overwrite user data in `uploads/` or `outputs/`.
>
> **Local endpoints:** backend `http://127.0.0.1:8001` (API docs at `/docs`); frontend Vite dev server at `http://localhost:5173`. On Windows, always launch the backend with `backend\.venv\Scripts\python.exe` (see **Run locally → Backend** below)—not a bare `python`, a repository-root `.venv`, or a Unix-style `bin\python.exe`.

## Run locally

### Backend

Use Python 3.11 for the backend environment. OCR runs **in-process**, so the
server only has PaddleOCR when uvicorn itself is started from
`backend\.venv`. Launching with a bare `python`/`uvicorn` uses the global
interpreter instead, and such a stray server keeps owning port `8001` even
after you start the correct venv server in another terminal (activating a
venv in one terminal does not affect another process) — requests then fail
with `No module named 'paddleocr'` at OCR time despite paddleocr being
installed in the venv.

**One-time setup** (skip if `backend\.venv` and `backend\.env` already exist):

```powershell
cd backend
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
copy .env.example .env   # then set GROQ_API_KEY etc. in .env
```

**Everyday run** — use the launcher. It verifies that paddleocr is
importable from `backend\.venv\Scripts\python.exe`, refuses to start a
second server if port `8001` is already owned (and names the owning process),
and starts a single uvicorn process (no `--reload`, so the owning
interpreter is unambiguous; job/inpaint workers inherit the same
interpreter):

```powershell
cd backend
.\run.cmd
```

Run `.\run.cmd` (works in both `cmd.exe` and PowerShell, and by
double-clicking it in Explorer). Do **not** double-click or run `run.ps1`
directly: `.ps1` has no file association on typical Windows installs, so
outside PowerShell it just opens in Notepad instead of executing. From
PowerShell you can equivalently run
`powershell -ExecutionPolicy Bypass -File .\run.ps1`.

Equivalent manual command (same interpreter requirement):

```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

**Verify the running server** — `GET http://127.0.0.1:8001/api/v1/health`
returns `ocr.runtime` identifying the process that actually answered. It
must show `python_executable` ending in `backend\.venv\Scripts\python.exe`,
`paddleocr_found: true`, and a `paddleocr_spec_origin` inside
`backend\.venv\Lib\site-packages`. The startup log prints the same
`OCR RUNTIME DIAGNOSTICS` line. If OCR ever fails with
`No module named 'paddleocr'`, check that block (and who owns the port,
`Get-NetTCPConnection -LocalPort 8001 -State Listen`) before reinstalling
anything — a wrong-interpreter process is almost always the cause.

PaddleOCR downloads models on first detection/OCR call. First run is slow; later calls reuse loaded models on CPU.

### Frontend

```powershell
cd frontend
npm install
npm run dev
```

Open http://localhost:5173. The dashboard talks to `http://127.0.0.1:8001` (`VITE_API_BASE_URL`).

To translate with Groq, put a newly created key in `backend/.env` as `GROQ_API_KEY=...`, set `TRANSLATE_PROVIDER=groq` for API requests that omit the provider, or select **Groq** in the translation or pipeline page. The key stays on the backend; do not put it in a frontend `.env` or commit it. The default model is configurable with `GROQ_MODEL`.

## Pipeline APIs

| Stage                     | Method | Path                       |
| ------------------------- | ------ | -------------------------- |
| Health                    | GET    | `/api/v1/health`           |
| Upload                    | POST   | `/api/v1/image/upload`     |
| Source language detection | POST   | `/api/v1/language/detect`  |
| Preprocess                | POST   | `/api/v1/image/preprocess` |
| Detection                 | POST   | `/api/v1/detection`        |
| OCR                       | POST   | `/api/v1/ocr`              |
| Bubbles                   | POST   | `/api/v1/bubbles/detect`   |
| Text removal              | POST   | `/api/v1/text-removal`     |
| Translate                 | POST   | `/api/v1/translate`        |
| Render                    | POST   | `/api/v1/render`           |
| Full pipeline             | POST   | `/api/v1/process`          |

### Primary APIs

Three independent endpoints wrap the same tested OCR, restoration, and translation services for direct frontend/extension use. They accept JSON, and each can also accept `multipart/form-data` with a `file` upload (except translation, which is text-only).

| Purpose             | Method | Path                          | Returns                                                                                                                                                                |
| ------------------- | ------ | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OCR / detection     | POST   | `/api/v1/ocr/detect`          | `text_regions[]` with `region_id`, `original_text`, `bbox`, `polygon`, `position`, `source_language`, `region_type`, `confidence`, `orientation`, `reading_direction`  |
| Text removal        | POST   | `/api/v1/text-removal/apply`  | cleaned image URL, dimensions, per-region `status`/`removed`/`mask_pixels`, mask artifacts                                                                             |
| Translation overlay | POST   | `/api/v1/translation/overlay` | CSS overlay JSON: `image`, `source_language`, `target_language`, `text_regions[]` with `translated_text`, pixel `position`, CSS `style`, and per-region `render` flags |

- `ocr/detect` accepts `image_id` or a `file`; source language defaults to auto-detection and region types use `speech_bubble`, `narration_box`, `floating_text`, `sound_effect`, or `unknown`.
- `text-removal/apply` accepts `image_id` plus either explicit `regions` or `region_ids` from prior OCR, and never overwrites the original upload.
- `translation/overlay` accepts explicit `regions` or an `image_id` with stored OCR, plus optional `context`, `glossary`, font bounds, and `writing_mode` (`auto`, `horizontal`, `vertical`). It never draws onto the image; the response is render-ready JSON for the frontend.
- All three return `success`, `request_id`, `job_id`, and `processing_time_ms`. Errors keep the existing `detail` field for older clients and add a structured `error` object.
- Concurrency is bounded by `MAX_CONCURRENT_REQUESTS`, `OCR_MAX_CONCURRENCY`, `INPAINT_MAX_CONCURRENCY`/`INPAINT_PROCESS_WORKERS`, and `TRANSLATION_MAX_CONCURRENCY` in `backend/.env`. Requests wait for a free slot for up to `REQUEST_QUEUE_TIMEOUT_SECONDS` (75 s by default, longer than one page's OCR) and then return HTTP 503 with `Retry-After` instead of piling up unbounded work.

Select **Auto-detect** as the source language on upload to identify Japanese, Korean, Chinese, or English during OCR or full-pipeline processing. Detection compares OCR results across supported language models, so the first auto-detection may take longer while models are loaded. The detected language is saved with the image and used by later stages.

Artifacts live under `backend/outputs/<image_id>/` and stay until you delete the test.

## Hardware

Designed for **CPU inference**, lazy OCR loading, tiling for long webtoons, and bounded concurrency. Do not expect GPU.

## Accuracy

OCR quality depends on font, resolution, and language model. This bench exposes confidence, missed regions, and manual correction instead of claiming a single accuracy number.

Bubble detection uses closed-contour geometry as a conservative baseline. It distinguishes speech bubbles from rectangular narration boxes, exposes the evidence behind its heuristic score, and leaves uncertain OCR regions unmatched; borderless containers and stylized sound effects may need manual classification. The bubble dashboard supports type changes and vertex editing.

Text removal builds a white-means-remove / black-means-preserve mask from thresholded ink inside each OCR polygon, with bounded adaptive expansion and optional bubble-outline protection. Telea and Navier–Stokes inpainting are available with region-sized radii; the original upload is never overwritten. Mask and restored-image diagnostics are returned by the API.

Run the focused geometry, detector, and restoration tests with:

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -q tests\test_geometry.py tests\test_bubble_detector.py tests\test_text_remover.py
```

These tests generate synthetic pages; they do not replace validation on representative manga pages.
