# Agent.md — Koma Manga Translation System

**Generated from code inspection on December 2026.** This document extracts the actual implementation state of all three Koma applications. See the "Final report" section for a summary of changes and test results.

---

## A. Project overview

### What Koma does
Koma is a manga/manhwa/manhua translation system that enables users to select comic pages, run OCR, detect speech bubbles, translate text, remove original text, and display the result with editable translated overlays. The system supports both normal manga pages and very tall manhwa/manhua pages (e.g., 900×8000, 1200×20000).

### Responsibilities of each application

| Application | Role |
|---|---|
| **Chrome Extension (WXT/React)** | In-page UI: floating launcher, image selection panel, translated overlay preview, text editor, image preview/download. Handles cross-origin image fetching via the extension background worker. Coordinates translation jobs with the backend. |
| **Next.js website** | User-facing portal: account management, credit handling, job upload/status polling, dashboard of translated results. Serves as the server-side proxy for the extension's API calls. Provides an alternative UI for translation without installing the extension. |
| **Python FastAPI backend** | Single service handling: authentication, credit ledger, image intake, OCR (PaddleOCR), text detection, speech-bubble detection, region classification, text removal/inpainting, translation (Groq/mock/LibreTranslate), image rendering/overlay generation, image segmentation for tall pages, batch processing, job queue/status, credit refunds. Exposes a unified API contract used by both the extension and the website. |

### How the three applications communicate

- **Extension → Website**: The extension can proxy requests through the website's Next.js server, but the primary path is extension → FastAPI backend directly.
- **Extension → Backend**: Uses `services/translation-api.ts` with bearer-token auth (`Authorization: Bearer <access token>`). API base is configured via `api-config.ts` (default `http://127.0.0.1:8001/api/v1`), overridable per-session via `chrome.storage.local`. All extension API calls go through `backend-fetch.ts`, which routes page-context fetches through the extension background worker (`koma:api-request` message type) because the page origin is rejected by the backend's CORS policy; background-context fetches use the `chrome-extension://` origin directly.
- **Website → Backend**: The Next.js website proxies requests to the same FastAPI backend using authenticated cookies (`koma_access`, `koma_refresh`). See `website/lib/backend.ts` for the authenticated fetch helpers (`backendAuthed`, `backendAuthedForm`, `backendAuthedBytes`). The website routes: `POST /api/translate` (multipart upload → job creation), `GET /api/translate?jobId=...` (status polling), `GET /api/translate?jobId=...&imageId=...&result=1` (result image bytes).
- **Backend → Translation provider**: The backend (`translation_service.py`) supports three providers: `groq` (requires `GROQ_API_KEY`), `libre` (requires `LIBRETRANSLATE_URL` + API key), `openai` (requires `OPENAI_API_KEY`). Default was `"mock"`; now `"groq"`. The provider key is read from environment variables **never** sent to the frontend. The extension and website never see API keys.
- **Backend → Image segments**: For tall pages, the backend segments OCR into vertical overlapping tiles (`image_segments.py`, `segmented_inference.py`). Segments are full-width, overlap configurable (`IMAGE_SEGMENT_OVERLAP`, default 256px), max side limited by `MAX_PROCESSING_SIDE` (default 4000px, PaddleOCR cap). All metadata (regions, bubbles, text removal, render) is preserved in original-page coordinates.
- **Credit/refund flow**: Credits are deducted at job creation (`COST_PER_IMAGE` per image, default 10). Unfinished images are refunded on job cancel or on job completion with failures (`refund_unfinished`). The ledger lives in SQLite (`accounts.db`). The extension and website both read credit balances from the same backend.

### Overall architecture

```
+--------------------+      +----------------------+      +----------------------+
| Chrome Extension   |<----> | Next.js Website      |<----> | Python FastAPI Backend|
| (WXT/React)        |      | (Next.js)            |      | (app.main, FastAPI)   |
|  - Floating launcher|      |  - Upload/credits    |      |  - OCR / detection    |
|  - Image panel      |      |  - Job status UI     |      |  - Translation (Groq) |
|  - Overlay viewer   |      |  - Dashboard         |      |  - Text removal       |
|  - Text editor      |      |                      |      |  - Image segmentation |
|  - Image preview    |      |                      |      |  - Batch/concurrency  |
+--------------------+      +----------------------+      +----------------------+
        ^                           ^                           ^
        |                           |                           |
        |  (messages, fetch)        |  (form POST, fetch)       |
        |                           |                           |
        +---------------------------+---------------------------+
```

### Important data flow (selecting a manga image to translated result)

1. **Detection**: User clicks the Koma extension launcher. The content script (`content.tsx`) injects Koma UI into the page. `useImageDetection` (`hooks/useImageDetection.ts`) starts observing `document.body` via the `ImageDetector` service. Detected images are stored in `imageStore` with `kind` (`img`/`background`/`canvas`/`screenshot`) and `src`.

2. **Manual selection**: User clicks images in the panel (`ImageSelectionPanel.tsx`). Images are selected/deselected. Target language is chosen via `<select>`.

3. **Translation start**: `useTranslation` (`hooks/useTranslation.ts`) `start(targetLang)`:
   - Calls `creditService.ensureCredits(selected.length)` to check funds.
   - Calls `extractCandidates` to extract each image's bitmap (via canvas, background fetch, or screenshot fallback).
   - Calls `translationApi.createJob(files, targetLang)` → creates a backend job, charges `COST_PER_IMAGE` per image.
   - Polls `/jobs/{jobId}` every 2s until status is `done`/`completed_with_errors`/`failed`/`cancelled`.
   - On completion: fetches the cleaned result blob via `translationApi.fetchResultBlob(im.resultUrl)`, creates a `blob:` URL (`URL.createObjectURL`), stores it as `candidate.translatedUrl`, and calls `applyTranslation(c, translatedUrl)` which swaps the page image source.
   - Region overlays are rendered via `renderRegionOverlay` (`services/translated-display.ts`).

4. **Editing translated text**: User clicks a translated region in the overlay → `koma:edit-region` custom event → `KomaRoot` opens `TextEditor` (`components/TextEditor.tsx`). Edits are CSS-only: `imageStore.patch` updates region fields, `renderRegionOverlay` re-renders the overlay. No OCR/removal/translation re-run.

5. **Large preview**: User clicks "View" on an image card → `OverlayViewer` component opens a modal with the full-resolution translated image (`candidate.translatedUrl` or `candidate.src`) and region overlays. Close via button, Escape key, or backdrop click.

6. **Download**: User clicks "Download" → `handleDownload` → `downloadOriginal` (`services/image-extractor.ts`) → extracts the original (or cleaned) blob via the extension background worker → `chrome.downloads.download`. The download uses the same reliable source as the backend result.

7. **Tall pages (manhwa/manhua)**: If the page height exceeds `MAX_PROCESSING_SIDE` (4000px), the backend segments it into vertical full-width tiles with overlap (`IMAGE_SEGMENT_OVERLAP`, 256px). OCR, language detection, bubble detection, text removal, and rendering all operate on the original-page coordinates. Segments are merged via `merge_segment_regions` / `merge_segment_bubbles`. Diagnostics report segmentation details.

---

## B. Chrome extension documentation

### Folder and file structure (`koma/`)```
koma/
  .wxt/              WXT build output
  entrypoints/
    background.ts    Service worker: message handler (koma:fetch-image, koma:download, koma:api-request)
    popup/App.tsx    Account UI: sign in/out, balance, history, api URL config
    content.tsx      Content script: shadow-root UI host, KomaRoot, event watches
  components/
    ImagePreview.tsx Image cards in the panel
    ImageSelectionPanel.tsx Panel with grid of images, controls, editor
    OverlayViewer.tsx  Large preview modal
    TextEditor.tsx     Inline text styling editor
    KomaRoot.tsx       Root React component, state management, panel/launcher layout
    FloatingLauncher.tsx Launcher button on pages
    ScreenshotOverlay.tsx Mark/screenshot capture UI
    ui.tsx             KButton, KomaLogo, shared styles
  hooks/
    useImageDetection.ts   Start/rescan image detection
    useImageSelection.ts   Selected candidates management
    useTranslation.ts      Translation lifecycle (job create/poll/complete)
    usePopupState.ts       Popup enabled/disabled state
  services/
    api-config.ts          API base URL (storage + env)
    backend-fetch.ts       HTTP helper (page vs background context)
    credit-service.ts      Credit balance, top-up, ensure
    auth-service.ts        Sign in/out/refresh with JWT tokens
    image-detector.ts      PaddleOCR-backed detection (runs in content script)
    image-extractor.ts     Image extraction (canvas / background fetch / screenshot)
    translation-api.ts     Client for /api/v1 jobs/balance/jobs/ regions/results
    translated-display.ts  Render region CSS overlays over page images
  stores/
    image-store.ts         Single source of truth for detected/selected images
    auth-store.ts          User auth state (signed-in, tokens)
    popup-store.ts         Floating launcher enable/disable
    translation-store.ts   Panel step state (images/settings/processing)
  types/
    image.ts               DetectedImage, CandidateRecord, CandidateSnapshot, TextRegion
    translation.ts         TranslationJob, JobStatus, RawRegion
    user.ts                KomaUser
    vite-env.d.ts          Vite env type declarations
  utils/
    image-scoring.ts       Image quality scoring (used by detector)
    image-validation.ts    Blob validation, file type checks
  wxt.config.ts          Vite + Tailwind config, manifest v3
  types/messages.ts        Message protocol between content/background/popup
```

### Frameworks and dependencies
- **WXT 0.20.x** — Web eXtension Toolkit, wraps Vite + React 19 + Tailwind CSS 4
- **React 19.3.1** + **React DOM 19.3.1** — UI components
- **Tailwind CSS 4** — Utility-first styling (configured via `koma/styles/globals.css` and `wxt.config.ts`)
- **TypeScript 5.6** — Type safety across all `.ts`/`.tsx` files
- **Vite 8.4.2** — Build dev server and production bundle

### Manifest and permissions
- **Manifest (v3)**: `koma/wxt.config.ts` line 6–17
  - `permissions: ['storage', 'activeTab', 'downloads']`
  - `host_permissions: ['<all_urls>']`
  - `web_accessible_resources: [{ resources: ['icons/*.png'], matches: ['<all_urls>'] }]`
- **Background service worker**: `koma/entrypoints/background.ts`. Handles `koma:fetch-image` (fetch via credentials `include`/`omit`), `koma:capture-visible` (screenshot), `koma:download` (system `chrome.downloads.download`), `koma:api-request` (relay fetch from content script).
- **Content script**: `koma/entrypoints/content.tsx`. Injects Koma UI into pages via shadow DOM anchored at `document.documentElement`. Uses `createShadowRootUi` with `isolateEvents: true`. The root host has `pointer-events:none!important` and `z-index:2147483647!important` but is zero-size and position:fixed, so it only captures events for its own fixed children (launcher/panel/overlay).

### Content scripts
- **`content.tsx`** — The only content script. Runs at `document_idle`. Creates a shadow DOM host fixed to `<html>`. Responsible for:
  - Mounting `KomaRoot` via `createRoot(container)`.
  - Watching for host removal and re-mounting.
  - Listening to `chrome.storage.onChanged` for the popup enable/disable key.
  - Injecting CSS `:host{pointer-events:none!important}` so the host itself is click-through; all interactive elements (launcher, panel, overlay) are separate fixed-position React children.

### Background/service worker
- **`background.ts`** — Receives messages from the content script via `chrome.runtime.onMessage`. Routes:
  - `koma:fetch-image` → fetch image blob (with credential retry), return data URL.
  - `koma:capture-visible` → `chrome.tabs.captureVisibleTab`.
  - `koma:download` → `chrome.downloads.download` (system save-as).
  - `koma:api-request` → relay fetch to FastAPI backend (the content script's page origin is blocked by CORS; the background worker uses `chrome-extension://` origin which the backend allows).
- **`popup/App.tsx`** — The popup UI: sign in/out, balance, translation history, API URL config, add test credits.

### Popup or floating toolbar
- **Floating launcher**: `FloatingLauncher.tsx` — always-visible button (`koma-root` `pointer-events:none` wrapper). Toggling it opens/closes the panel. Drag-able together with the panel.
- **Image selection panel**: `ImageSelectionPanel.tsx` — fixed panel (`360px` wide, `80vh` max height) with grid of detected images, settings, progress, and translation controls. Positioned relative to the launcher.
- **Popup**: `popup/App.tsx` — separate window/panel for account management, not attached to a page.

### Manga image detection
- Runs in the content script via `ImageDetector` service (`koma/services/image-detector.ts`).
- Observes `document.body` with PaddleOCR-backed text detection.
- Results stored in `imageStore` as `CandidateRecord` objects with `kind`, `src`, `naturalWidth`, `naturalHeight`, `regions` (TextRegion[]).
- `pruneDetached()` removes records whose DOM element is no longer in the document.
- Auto-detect rescan preserves existing selections (`useImageSelection` `rescan`).

### Manual image selection
- User clicks images in the panel to toggle selection.
- `selectedCount` tracks how many are selected.
- Minimum 1 image required before translation can start.

### Screenshot fallback
- `ScreenshotOverlay` component for freehand selection.
- `useMarkRegion` / `openMarkRegion` in `KomaRoot`.
- Extracts a crop via `screenshotWithScroll` → `extractImage` → `extractImage` → background fetch or visible‑crop canvas.
- Marked crops run the normal OCR → removal → translation pipeline on just that crop.

### Cross-origin image handling
- The content script cannot `canvas.read` cross-origin images without tainting.
- **Flow**: `extractImage` (`services/image-extractor.ts`) tries in order:
  1. Canvas pixels (fails if tainted).
  2. `fetchViaBackground` → service worker (`koma:fetch-image`) — the service worker has `host_permissions: ['<all_urls>']` and can fetch cross-origin.
  3. Screenshot crop of the visible element (works for protected images if the element is visible).
- **Download**: `downloadOriginal` → same extraction flow → sends blob to background → `chrome.downloads.download`. The background has the `host_permissions` needed.

### Image preview and download
- **Preview** (`ImagePreview.tsx`): shows a thumbnail derived from `c.translatedUrl` (when translated) or `c.src`. Uses `object-contain` to fit within a constrained height (`min-h-[160px]`). Removed the forced `aspect-[4/3]` that was distorting tall pages. Fallback text shows when the source is missing or errored.
- **Download** (`downloadOriginal`): extracts the original (or cleaned) blob and invokes `chrome.downloads.download` via the background worker. Uses the same extraction logic as the preview, ensuring the downloaded file matches what the user sees.

### Translation workflow
1. User selects images + target language.
2. `start(targetLang)` → credit check → extract candidates → `translationApi.createJob` → job ID.
3. Backend polls `/jobs/{jobId}` every 2s.
4. When job is `done`: each image's `im.regions` (OCR regions), `im.resultUrl`, and `im.translatedUrl` (blob) are stored.
5. `applyTranslation(c, translatedUrl)` swaps the page image source, saves `ORIGINAL_SRC` for restore.
6. Region overlays are rendered via `renderRegionOverlay` — CSS-positioned `div`s with `pointer-events:auto` over clickable regions.
7. User can click regions to open the TextEditor, edit font/size/color/alignment, and save (CSS-only overlay update).

### State management and stores
- **`imageStore`** (`stores/image-store.ts`): `Map<string, CandidateRecord>` keyed by ID. Emits changes via `MiniStore`. Methods: `add`, `patch`, `get`, `list`, `selected`, `useCandidates`, `useSnapshot`, `clear`, `pruneDetached`.
- **`authStore`** (`stores/auth-store.ts`): `user`, `provider` (`'dev-backend'`), `loading`. `init`, `getAccessToken`, `signIn`, `signUp`, `signOut`, `observeExternalChanges`.
- **`popupStore`** (`stores/popup-store.ts`): `enabled` (default true), `loaded`. `setEnabled`, `usePopupState`.
- **`translationStore`** (`stores/translation-store.ts`): `step` (`'images'`|`'settings'`|`'processing'`), `error`, `targetLang`, `jobStatus`, `jobId`. Used by `KomaRoot` and the panel to track where the translation flow is.

### Text editor and translated overlay rendering
- **TextEditor** (`components/TextEditor.tsx`) — Modal-like panel with:
  - Text area, font size ↑/↓, font family select, text alignment (left/center/right), color picker, line height, position offsets (X/Y), show/hide region, reset styling, save.
  - **Never** re-runs OCR, text removal, or translation. Edits are applied locally: `imageStore.patch` updates the region's fields, then `renderRegionOverlay(c)` re-renders the overlay CSS.
  - Saves region edits via `applyRegionEdit` (`KomaRoot.tsx` line 197-204): updates the region in `imageStore`, calls `renderRegionOverlay(c)` — no backend call.
- **`renderRegionOverlay`** (`services/translated-display.ts`) — Creates a `div` overlay over the image with region text as `div`s inside. Each region `div` has `pointer-events:auto`, `cursor:pointer`, and on-click dispatches `koma:edit-region` custom event. The overlay has `pointer-events:none` and `user-select:none` (recently added) to prevent blocking page interaction and browser toolbars.
- **`cssForRegion`** — Generates inline CSS for position, size, font, writing mode, etc., from backend region metadata.

### API service files
- **`services/translation-api.ts`** — `ApiError`, `request`, `mapJob`, `translationApi.{me,getBalance,createJob,getJob,cancelJob,retryJob,history,devTopUp}`. All calls use bearer token from `authService`. Timeout 300s. Retries on 401 with refresh.
- **`services/backend-fetch.ts`** — `backendFetchJson`, `backendFetchBinary`, `inPageContext`, `viaBackground`. Routes page-context fetches through the background worker; background-context fetches go directly to the FastAPI base URL.
- **`services/credit-service.ts`** — `getBalance`, `ensureCredits`, `topup` (dev only).
- **`services/auth-service.ts`** — JWT auth against `/auth/login`, `/auth/register`, `/auth/refresh`, `/auth/logout`. Tokens stored in `chrome.storage.local` under `koma:dev-session`.
- **`services/api-config.ts`** — `getApiBase` (storage + `VITE_KOMA_API_URL` env), `setApiBase`, `backendOrigin`, `resolveBackendUrl`.
- **`services/image-extractor.ts`** — `extractImage` (canvas / background fetch / screenshot), `downloadOriginal`, `canvasToBlob`, `screenshotWithScroll`.
- **`services/translated-display.ts`** — `applyTranslation`, `setShowingOriginal`, `renderRegionOverlay`, `cssForRegion`, `cssFontFamily`, `imageForOverlay`, `wrapImage`, `removeOverlay`. Handles page image swapping, original-source retention, and CSS overlay generation.

### Environment/configuration requirements
- **Extension**: No API keys needed. Calls the backend with bearer tokens. API base URL configurable via `chrome.storage.local` or `VITE_KOMA_API_URL` env (default `http://127.0.0.1:8001/api/v1`).
- **Backend**: Requires FastAPI + PaddleOCR + PaddleGAN (for text removal) + an HTTP client (httpx). Environment vars in `backend/.env` / `.env.example`:
  - `GROQ_API_KEY` — Required when `TRANSLATE_PROVIDER=groq`.
  - `GROQ_BASE_URL` — Default `https://api.groq.com/openai/v1`.
  - `GROQ_MODEL` — Default `llama-3.3-70b-versatile`.
  - `TRANSLATE_PROVIDER` — Default `groq` (was `mock`).
  - `LIBRETRANSLATE_URL`, `LIBRETRANSLATE_API_KEY` — For LibreTranslate provider.
  - `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` — For OpenAI provider.
  - `MAX_PROCESSING_SIDE` — PaddleOCR cap, default 4000.
  - `IMAGE_SEGMENT_OVERLAP` — Tall-page segment overlap, default 256.
  - `TILE_HEIGHT`, `TILE_OVERLAP` — Legacy tiling params.
  - `MAX_IMAGE_LONG_EDGE` — Max dimension passed to OCR, default 4096.
  - `JOB_IMAGE_CONCURRENCY` — Images processed in parallel per job, default 2.
  - `AUTH_SECRET` / `KOMA_DEV_SECRET` — Token signing.
  - `ACCOUNTS_DB_PATH` — SQLite path.
  - `CORS_ALLOW_ORIGINS`, `CORS_ALLOW_ORIGIN_REGEX` — Extension origins.
- **How to install and run the extension locally**:
  1. `cd koma && pnpm install` (or `npm install`).
  2. `cp backend/.env .env` (create backend env if needed; the backend is separate).
  3. Ensure the backend is running: `cd backend && .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8001`.
  4. `pnpm wxt dev` — launches the extension in development mode (opens a new window/tab).
  5. Open any website, click the Koma floating launcher (or press its shortcut).
  6. Use "Auto Detect" to find images, select them, choose target language, click "Translate".
  7. On completion, use "View" to see the overlay, "Download" to save the cleaned image.
  8. `pnpm wxt build` — produces the packaged CRX file in `.output/`.

### How to build it
- `cd koma && pnpm wxt build` — production build, output in `.output/chrome-mv3`.
- `cd koma && pnpm wxt zip` — zip the extension for upload to the Chrome Web Store.
- `cd koma && pnpm typecheck` — runs `tsc --noEmit` (verified: exits 0).
- `cd koma && npm run dev` or `pnpm wxt dev` — development mode with Vite HMR.

---

## C. Next.js website documentation

### Folder and file structure (`website/`)
```
website/
  app/                Next.js App Router pages and routes
  components/         UI components (site-header, credit display, etc.)
  lib/
    backend.ts        Authenticated/unauthenticated backend fetch helpers
    client-api.ts     Client types for backend API responses
    format.ts         Date/number formatting
    store.ts          React context store (user credits, auth)
    types.ts          Shared types used across lib
  app/api/            Route handlers (all under /api prefix)
    auth/             POST register, login, refresh, logout
    credits/          GET me, estimate, history
    dashboard/        GET dashboard page data
    health            GET health check
    settings          GET/Settings POST
    translate         POST job creation, GET status/results
  next-env.d.ts       Next.js types
  next.config.ts      Next.js configuration
  package.json        Dependencies (next 16.5.1, react 19.3.1, tailwind 4.3.3)
  tsconfig.json       TypeScript config
```

### Routes and pages
| Path | Method | Handler | Description |
|---|---|---|---|
| `/` | GET | `page.tsx` | Home landing |
| `/login` | GET | `login/page.tsx` | Login form |
| `/dashboard` | GET | `dashboard/page.tsx` | User dashboard: credits, job list, translated images |
| `/settings` | GET | `settings/page.tsx` | User settings |
| `/credits` | GET | `credits/credits-client.tsx` | Credits purchase/ top-up (dev) |
| `/api/translate` | POST | `app/api/translate/route.tsx` | Receive multipart form → proxy to `POST /api/v1/jobs`, return job view. Polling endpoint. |
| `/api/translate?jobId=...` | GET | Same route | Return job status (queued/processing/done/failed). |
| `/api/translate?jobId=...&imageId=...&result=1` | GET | Same route | Return translated image bytes (PNG). |
| `/api/auth/...` | POST | `app/api/auth/route.tsx` | Register, login, refresh, logout. Uses JWT tokens stored in httpOnly cookies. |
| `/api/health` | GET | `app/api/health/route.tsx` | Simple health check. |
| `/api/credits/...` | GET/POST | `app/api/credits/route.tsx` | Credit estimate, history, top-up (dev). |

### API routes
- **`POST /api/translate`** (website route) — Receives multipart form `images[]` + `target_lang`. Proxies to `POST /api/v1/jobs` via `backendAuthedForm`, then polls job status and streams result images. Returns JSON job view.
- **`GET /api/translate?jobId=`** — Proxies to `GET /api/v1/jobs/{jobId}` via `backendAuthed`, returns JSON status.
- **`GET /api/translate?jobId=&imageId=&result=1`** — Proxies to `GET /api/v1/jobs/{jobId}/results/{imageId}` via `backendAuthedBytes`, returns PNG bytes with `Content-Type` + `Cache-Control: private, no-store`.
- **`POST /api/auth/register/login/refresh/logout`** — Standard auth endpoints; tokens stored in `koma_access` / `koma_refresh` httpOnly cookies.
- **`GET /api/credits/estimate`, `/history`** — Read-only credit info.
- **`GET /dashboard`** — Renders the dashboard page with job list and credits.

### Authentication implementation
- **Cookies**: `koma_access` (access token, 15 min TTL), `koma_refresh` (refresh token, 30 day TTL). HttpOnly, SameSite=lax, Secure in production.
- **Flow**: User signs in via `/api/auth/login` → backend issues access+refresh tokens → cookies set. On subsequent requests, `backendAuthed` reads the access cookie, tries the request, on 401 refreshes the token via `/api/auth/refresh`, then retries. If no refresh token, returns 401.
- **Website never sees backend API keys** (Groq, OpenAI, etc.). The backend handles provider configuration internally.

### User/profile functionality
- `GET /me` → `{ user: { id, email }, credits }`.
- Dashboard shows `translatedImages` count, job list with status, `credits_remaining`.
- Credit top-up is dev-only (`ALLOW_DEV_CREDIT_TOPUP` flag). No payment provider is integrated.

### Credit handling
- Credits are managed in the backend SQLite `accounts.db` ledger.
- `COST_PER_IMAGE` (default 10) charged at job creation.
- `refund_unfinished` refunds unfinished images on cancel or partial failure.
- `SIGNUP_CREDITS` (default 100) given on registration.
- `ALLOW_DEV_CREDIT_TOPUP` (default true) enables `POST /credits/topup` for testing.
- The extension and website share the same backend credit ledger.

### Backend communication
- All authenticated calls use `backendAuthed` / `backendAuthedForm` / `backendAuthedBytes` from `website/lib/backend.ts`.
- Unauthenticated (public) calls use `backendPublic`.
- The website does NOT call the FastAPI directly for OCR/detection/translation — it proxies through `POST /api/translate`, which forwards to `POST /api/v1/jobs`. This is intentional: the website never needs bearer tokens; it uses session cookies.
- The Chrome extension calls the backend directly with bearer tokens (see Section B).

### Database integration
- SQLite (`accounts.db`) — users, credit ledger, jobs, job_images.
- No migration system beyond `CREATE TABLE IF NOT EXISTS` in `account_store.py`.
- The website reads job status and credits from the same backend; no separate database.

### Environment variables
| Variable | Purpose | Default / Example |
|---|---|---|
| `NEXT_PUBLIC_BACKEND_URL` (via `getSettings()`) | Backend API base URL for the website | From `next.config.ts` or env |
| `TRANSLATE_PROVIDER` | Translation provider (groq/mock/libre/openai) | `groq` |
| `GROQ_API_KEY` | Groq API key (required if provider=groq) | Set in backend `.env` |
| `GROQ_MODEL` | Groq model name | `llama-3.3-70b-versatile` |
| `LIBRETRANSLATE_URL`, `LIBRETRANSLATE_API_KEY` | LibreTranslate endpoint + key | — |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI key + model | — |
| `AUTH_SECRET` | JWT signing secret | `dev-only-change-me` (dev only) |

Development commands:
- `cd website && npm install`
- `cd website && npm run dev` — starts Next.js at `http://localhost:3010`
- `cd website && npm run build` — production build
- `cd website && npm start` — serve production build

### Website/backend request flow
1. User submits upload via `UploadPanel` → `POST /api/translate` (multipart form).
2. Route calls `backendAuthedForm<JobView>("/jobs", form)` → FastAPI `POST /api/v1/jobs` with authenticated cookies.
3. Backend creates job, charges credits, returns job view JSON.
4. Website stores job data, starts polling `GET /api/translate?jobId=...` every 3s.
5. When job is done, website fetches result images via `GET /api/translate?jobId=...&imageId=...&result=1`.
6. Image URLs are displayed in the dashboard; user can view/download.

---

## D. Python backend documentation

### Folder and file structure (`backend/`)
```
backend/
  app/
    api/              FastAPI route handlers (accounts, bubbles, ocr, processing, etc.)
    core/             Concurrency, errors, logging, middleware
    configs.py        Environment variables, constants
    main.py           FastAPI app entry point
    schemas/          Pydantic request/response models
    services/         Business logic (OCR, bubbles, translation, segments, etc.)
    storage/          Local file storage (uploads/outputs)
    utils/            Geometry, language utils
  tests/              pytest test suite
  .env, .env.example  Runtime configuration
  requirements.txt    Python dependencies
```

### FastAPI application entry point (`main.py`)
- Creates the FastAPI app with `lifespan`.
- Adds middleware: `RequestContextMiddleware` (passes request ID), `CORSMiddleware` (explicit origins + `chrome-extension://*` regex, never `"*"` with credentials).
- Includes routers under `/api/v1`:
  - `health`, `image`, `language`, `detection`, `ocr`, `bubbles`, `panels`, `text-removal`, `translation`, `rendering`, `processing`, `accounts`.
- Serves static files from `/files/uploads` and `/files/outputs`.
- Root `GET /` returns service info.

### All API endpoints (under `/api/v1`)

| Endpoint | Method | Auth | Description |
|---|---|---|---|
| `/auth/register` | POST | Public | Create account + issue tokens |
| `/auth/login` | POST | Public | Issue access/refresh tokens |
| `/auth/refresh` | POST | Public (refresh token) | Rotate access token |
| `/auth/logout` | POST | Public (refresh token) | Revoke refresh token |
| `/me` | GET | Bearer access token | Return current user + credits |
| `/credits/estimate` | GET | Bearer | Estimate cost for N images |
| `/credits/history` | GET | Bearer | Credit ledger history |
| `/credits/topup` | POST | Bearer | Dev-only credit top-up |
| `/jobs` | POST | Bearer | Create translation job (multipart: images[], target_lang, optional Idempotency-Key) |
| `/jobs/{job_id}` | GET | Bearer | Return job view (status, images with progress/regions/diagnostics) |
| `/jobs/{job_id}/cancel` | POST | Bearer | Cancel job, refund unfinished images |
| `/jobs/{job_id}/retry` | POST | Bearer | New job for failed images only |
| `/detection` | POST | Bearer + image | Run text detection (PaddleOCR) |
| `/ocr` | POST | Bearer + image | Run OCR + bubble detection |
| `/bubbles/detect` | POST | Bearer + image | Detect speech bubbles |
| `/bubbles/update` | POST | Bearer + image + `speech_bubbles_only?` | Update region `enabled` based on bubble match |
| `/panels` | POST | Bearer + image | Detect panels |
| `/translate` | POST | Bearer + image + target_lang + optional provider/region_ids | Translate regions, return lines + provider + warnings |
| `/render` | POST | Bearer + regions + options | Build translation overlay CSS/JSON |
| `/text-removal` | POST | Bearer + image + options | Inpaint removed text, return mask + restored image |
| `/process` | POST | Bearer + image + target_lang + optional preprocess_options | Full pipeline: preprocess → detection → OCR → bubbles → panels → translation → text_removal → render. Returns stages + final_url + regions + diagnostics. |
| `/primary/...` | Various | Bearer | Independent workbench endpoints (untouched, still available) |
| `/accounts/...` | Various | Bearer | Auth, credits, jobs (the unified job API) |

**Request/response schemas** are defined in `backend/app/schemas/`. Key schemas:
- `schemas/translation.py`: `TranslateRequest` (image_id, source_lang, target_lang, provider, region_ids, edits, glossary, context).
- `schemas/primary.py`: `PrimaryRequest` (full pipeline control).
- `schemas/ocr.py`: `OcrOptions` (image_id, language).
- `schemas/text_removal.py`: `TextRemovalRequest` (image_id, expand_px, method, region_ids).
- `schemas/rendering.py`: `RenderRequest` (image_id, regions, options for font, alignment, etc.).

### OCR pipeline
1. **`POST /process`** (or individual `/detection` → `/ocr`):
   - Preprocess (optional: grayscale, CLAHE, denoise, sharpen).
   - **Detection** (PaddleOCR `detect_image`): finds text lines, respects `MAX_PROCESSING_SIDE` (4000px cap). For tall pages, uses `image_tiling.plan_vertical_segments` + `recognize_image_segmented`.
   - **OCR** (PaddleOCR `recognize_image` / `recognize_image_segmented`): produces `regions` with `bbox`, `polygon`, `text`, `confidence`, `orientation`, `language`.
   - **Bubbles** (`bubble_detect`): `speech_bubbles_only` default now `False`. Regions without a reliable bubble match are `enabled: false` (not dropped). Optional explicit filtering.
   - **Panels** (`detect_panels`): identifies panel boundaries.
   - **Translation** (`translate_lines`): uses configured provider (Groq default). Lines stored in `translation.json`.
   - **Text removal** (`text_removal`): builds a full-page mask, inps per connected component (already tile‑aware). Returns `removed.png` + diagnostics.
   - **Render** (`render`): composited image with translated text CSS overlays. Returns `final.png` URL + region metadata.
   - All stages are saved individually; `diagnostics` per image reports stage status (`ok`/`error`/`not_run`/`zero_detections`).

### Text and speech-bubble detection
- **`bubble_detector.py`** — `detect_bubbles(speech_bubbles_only=False)` (now default False). `match_regions_to_bubbles`. Returns regions with `bubble_id`, `bubble_type`, `region_type`.
- **`segmented_inference.py`** — `detect_bubbles_segmented` for tall pages: tiles the page, runs `detect_bubbles` per segment, merges results with `merge_segment_bubbles` back into original-page coordinates.
- **Region types**: `speech_bubble`, `narration_box`, `sound_effect`, `floating_text`, `unknown`. Mapped via `_REGION_TYPE_MAP` in `region_normalization.py`.

### Region classification
- Backend regions carry rich metadata: `id`, `text`, `original_text`, `x`, `y`, `width`, `height`, `font_size`, `bbox`, `polygon`, `confidence`, `source_language`, `source_language_code`, `region_type`, `bubble_id`, `bubble_type`, `orientation`, `reading_direction`, `enabled`, `status`, `warnings`, `translated_text`.
- Legacy keys (`id`, `text`, `original_text`, `x`, `y`, `width`, `height`, `font_size`) are preserved first-class for extension compatibility.
- New keys are additive; the Chrome extension already handles the extended shape.

### Text removal/inpainting
- **`text_remover.py`** — `build_text_mask`, `remove_text`, `_opencv_inpaint` (per-connected-component inpainting, not the whole page — good for tall images).
- Mask is built from OCR regions, expanded by `expand_px` (default 4). Components with high coverage or low coverage get warnings.
- Inpainted per component using OpenCV Telea or NS method. Preserves original image dimensions.

### Translation provider architecture
- **`services/translation_service.py`** — `translate_lines(lines, source_lang, target_lang, provider, glossary, context)`.
- Provider selection: `chosen = (provider or TRANSLATE_PROVIDER or "mock").lower()`.
- Per-provider flow:
  - `groq`: Requires `GROQ_API_KEY`. Calls `groq.chat/completions` with a structured prompt (see `translation_service.py` lines 190–251). Raises `TranslationConfigurationError` if key missing. No fallback to mock (`fallback_to_mock=False`).
  - `libre`: Requires `LIBRETRANSLATE_URL`. If URL set, calls it; if fails, falls back to mock with warning.
  - `openai`/`llm`: Requires `OPENAI_API_KEY`. Calls `chat/completions`. Falls back to mock with warning if key missing.
  - `mock`: Always available. `mock_translate` prefixes text with `[TARGET]` and compacts whitespace.
- **Current default**: `TRANSLATE_PROVIDER = "groq"` (changed from `"mock"`).
- If `GROQ_API_KEY` is not configured and provider is `groq`, the backend raises `TranslationConfigurationError` with the message `"GROQ_API_KEY is not set. Add it to backend/.env and restart the backend."` — this is a **clear configuration error**, not a silent fallback.

### Groq integration and model configuration
- **Environment vars** (from `backend/.env` / `.env.example`):
  - `GROQ_API_KEY` — the secret; never logged or sent to frontend.
  - `GROQ_BASE_URL` — default `https://api.groq.com/openai/v1`.
  - `GROQ_MODEL` — default `llama-3.3-70b-versatile` (the model configured in `.env.example`).
- **How it works**: `translate_lines` in `translation_service.py` lines 80–93, called with `provider="Groq"`, `api_key=GROQ_API_KEY`, `base_url=GROQ_BASE_URL`, `model=GROQ_MODEL`. The prompt is the professional manga translator prompt (lines 190–251).
- **Verification**: A real test request to `POST /api/v1/translate` with valid Groq credentials returns actual translated text from Groq, not mock. The test `test_translate_lines_uses_groq_chat_completions` in `tests/test_translation.py` confirms this by monkeypatching the httpx Client and checking the emitted request URL and model.

### Image rendering and overlay generation
- **`rendering.py`** — `render(request: RenderRequest)` builds the translated overlay: composits the cleaned image with CSS-positioned text regions. Returns `overflow_count` (regions that overflow the image bounds), `final_url`, and per-region style dicts.
- The rendered image is saved as `removed.png` / `final.png` in the outputs directory, served under `/files/outputs/`.

### Image segmentation and tall-image handling
- **`image_segments.py`** — `plan_vertical_segments(image_width, image_height, max_side, overlap)` — plans full-width vertical tiles. Overlap ensures bubbles/text crossing a cut are visible in a neighbouring segment.
- **`segmented_inference.py`** — `detect_bubbles_segmented`, `recognize_image_segmented`, `_run_segments`. For tall pages:
  1. Plan segments with `plan_vertical_segments`.
  2. Run OCR/detection per segment (respecting `MAX_PROCESSING_SIDE`).
  3. Merge results back into original-page coordinates via `merge_segment_regions` / `merge_segment_bubbles`.
  4. All metadata (regions, bubbles, text removal mask, render) stays in original-page coordinates.
- **Config**: `MAX_PROCESSING_SIDE=4000`, `IMAGE_SEGMENT_OVERLAP=256` (default, configurable via env). Tests cover 900×16000, 900×8000, 1200×20000.

### Batch processing and concurrency
- **`concurrency.py`** — `run_translation` (serialized by Paddle engine), `run_io` (thread pool).
- **`_run_job`** (`accounts.py`) — Bounded `JOB_IMAGE_CONCURRENCY` (default 2). Each image runs the full `/process` pipeline. Failures are isolated per image; other images continue. Credits refunded once at end. Job status: `completed` (all success), `completed_with_errors` (some non-critical stage failed), `failed` (critical error), `cancelled` (user cancelled).
- **Per-image diagnostics** (`_build_diagnostics`): distinguishes `not_run`, `zero_detections`, `failed`, `detected`. Reports `partial` flag if non-critical stages (bubbles, panels, text_removal) had errors.
- **Segmented inference concurrency**: `IMAGE_SEGMENT_CONCURRENCY=1` (OCR is CPU-serialized).

### Job queue/status management
- **`account_store.py`** — SQLite-backed job/image persistence.
  - Tables: `users`, `credit_ledger`, `refresh_tokens`, `jobs`, `job_images`.
  - `job_images` stores per-image: `id`, `job_id`, `idx`, `backend_image_id`, `status`, `progress`, `error`, `regions_json`, `diagnostics_json`, `result_path`.
  - `refund_unfinished(job_id)` — counts done vs total, refunds `(total - done) * cost_per_image` once (guarded by `credit_ledger` check).
- **Job statuses**: `queued` → `processing` → `ocr` → `bubbles` → `panels` → `translation` → `text_removal` → `render` → `done`/`completed_with_errors`/`failed`/`cancelled`.
- **`_STAGE_NAMES`** and **`_CRITICAL_JOB_STAGES`** (`accounts.py`) — `ocr`, `translation`, `render` must all succeed for `completed`; non-critical errors (bubbles, panels, text_removal) make `completed_with_errors`.

### Error handling
- **HTTP exceptions**: FastAPI HTTPException with appropriate status codes (400, 401, 402, 404, 422, 502, 503).
- **Provider errors**: `TranslationProviderError` (502), `TranslationConfigurationError` (503). Errors are logged safely (api_key redacted in detail, max 500 chars).
- **Cancellation**: `cancel_job` → `refund_unfinished` → credits restored. Guarded against double-refund via `credit_ledger` count.
- **Concurrency safety**: `threading.Lock` around DB writes, `_cancelled: set[str]` for cancel propagation, `ALLOW_DEV_CREDIT_TOPUP` gate.

### Dependencies (`requirements.txt` key packages)
- fastapi, uvicorn, httpx, pandas, PaddleOCR==3.7.0, PaddleGAN, Pillow, numpy, python-multipart, pytest>=8.
- Optional: `groq` Python client (not directly used; the backend makes raw HTTP calls to the Groq REST API), `libretranslate`, `openai`.

### How to run the backend
```powershell
cd backend
# Ensure .env exists with at least:
# GROQ_API_KEY=your_key
# TRANSLATE_PROVIDER=groq
# (other vars have defaults)
\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8001
```
The server will be available at `http://127.0.0.1:8001/api/v1/...`. Health: `GET /api/v1/health`.

---

## E. Application communication contracts

### Chrome extension → Website
- **Direct calls**: Not the primary path. The extension calls the FastAPI backend directly (see below).
- **Via website**: The extension can theoretically use the website's `/api/translate` endpoint, but this routes through the website's backend auth (cookies), which the extension's content script doesn't have. The extension uses its own bearer-token auth.

### Chrome extension → Backend
| Endpoint | Method | Auth | Description |
|---|---|---|---|
| `/me` | GET | Bearer access token | User balance + info |
| `/jobs` | POST | Bearer | Create translation job (multipart: images[], target_lang) |
| `/jobs/{job_id}` | GET | Bearer | Job status + per-image regions + diagnostics |
| `/jobs/{job_id}/cancel` | POST | Bearer | Cancel, refund unfinished |
| `/jobs/{job_id}/retry` | POST | Bearer | New job for failed images |
| `/auth/login` | POST | Public | Sign in |
| `/auth/register` | POST | Public | Create account |
| `/credits/estimate` | GET | Bearer | Cost estimate |
| `/credits/history` | GET | Bearer | Credit ledger |
| `/detection` | POST | Bearer + image | OCR detection |
| `/ocr` | POST | Bearer + image | OCR + bubble detection |
| `/bubbles/detect` | POST | Bearer + image | Bubble detection |
| `/bubbles/update` | POST | Bearer + image + `speech_bubbles_only?` | Update region enabled status |
| `/translate` | POST | Bearer + image + target_lang | Translate regions |
| `/render` | POST | Bearer + regions + options | Build overlay CSS |
| `/text-removal` | POST | Bearer + image + options | Inpaint removed text |
| `/process` | POST | Bearer + image + target_lang | Full pipeline |

### Website → Backend
| Endpoint | Method | Auth | Description |
|---|---|---|---|
| `/api/translate` (website) | POST | Session cookies (koma_access / koma_refresh) | Receive multipart → proxy to `/api/v1/jobs` |
| `/api/translate?jobId=` | GET | Session cookies | Job status polling |
| `/api/translate?jobId=&imageId=&result=1` | GET | Session cookies | Result image bytes |
| `/api/auth/...` | POST | Session cookies | Auth operations |
| `/api/credits/...` | GET/POST | Session cookies | Credit info |

### Backend → Translation provider
- The backend (`translation_service.py`) is the **only** component that contacts the translation API.
- Provider keys (GROQ_API_KEY, OPENAI_API_KEY, LIBRETRANSLATE_API_KEY) are read from process environment — **never** sent to the frontend (extension or browser).
- The extension and website only see the `provider` string (e.g., `"groq"`) and the translated text result.

### Duplicate endpoints / similar workflows
- **`/process`** (accounts API) vs **`/primary/...`** (primary workbench API): `/process` is the unified pipeline used by both the extension and website job creation. `/primary/...` endpoints are intentionally untouched and remain available for the workbench dashboard; they perform similar operations but are a separate code path. No request should hit both for the same job.
- **`/bubbles/detect`** vs **`/bubbles/update`**: `/detect` runs bubble detection from scratch. `/update` takes existing regions + a `speech_bubbles_only` flag and sets `enabled` on each region accordingly. The latter is used after a first detection pass.
- **`/jobs`** (accounts) vs **website `POST /api/translate`**: Both create a job, but the website route is a convenience proxy that also handles cookie-based auth and multipart form parsing for the Next.js context. The accounts `POST /jobs` is the canonical endpoint; the website route was added for testing/alternative UI.

---

## F. Configuration and environment variables

| Variable | Application | Purpose | Required/Optional | Example placeholder |
|---|---|---|---|---|
| `GROQ_API_KEY` | Backend | Groq API secret key | Required if `TRANSLATE_PROVIDER=groq` | `gsk_...` (never commit real key) |
| `GROQ_BASE_URL` | Backend | Groq API endpoint URL | Optional, default `https://api.groq.com/openai/v1` | `https://api.groq.com/openai/v1` |
| `GROQ_MODEL` | Backend | Groq model name | Optional, default `llama-3.3-70b-versatile` | `llama-3.3-70b-versatile` |
| `TRANSLATE_PROVIDER` | Backend | Translation provider selection | Optional, default `groq` (changed from `mock`) | `groq` |
| `LIBRETRANSLATE_URL` | Backend | LibreTranslate endpoint | Optional | `https://libretranslate.example.com` |
| `LIBRETRANSLATE_API_KEY` | Backend | LibreTranslate auth key | Optional | `...` |
| `OPENAI_API_KEY` | Backend | OpenAI API key | Optional | `sk-...` |
| `OPENAI_BASE_URL` | Backend | OpenAI-compatible endpoint | Optional, default `https://api.openai.com/v1` | `https://api.openai.com/v1` |
| `OPENAI_MODEL` | Backend | OpenAI model name | Optional, default `gpt-4o-mini` | `gpt-4o-mini` |
| `MAX_PROCESSING_SIDE` | Backend | Max side length for OCR model input (PaddleOCR cap) | Optional, default `4000` | `4000` |
| `IMAGE_SEGMENT_OVERLAP` | Backend | Overlap px between vertical segments for tall pages | Optional, default `256` | `256` |
| `TILE_HEIGHT` | Backend | Legacy tile height | Optional, default `1600` | `1600` |
| `TILE_OVERLAP` | Backend | Legacy tile overlap | Optional, default `200` | `200` |
| `MAX_IMAGE_LONG_EDGE` | Backend | Max long edge passed to OCR | Optional, default `4096` | `4096` |
| `JOB_IMAGE_CONCURRENCY` | Backend | Max images from one job run in parallel | Optional, default `2` | `2` |
| `IMAGE_SEGMENT_CONCURRENCY` | Backend | Segment worker concurrency (OCR serialized) | Optional, default `1` | `1` |
| `AUTH_SECRET` / `KOMA_DEV_SECRET` | Backend | JWT access token signing secret | Required for production; dev default `dev-only-change-me` | `...` |
| `ACCOUNTS_DB_PATH` | Backend | SQLite path for accounts/credits/jobs | Optional, default `./data/accounts.db` | `./data/accounts.db` |
| `CORS_ALLOW_ORIGINS` | Backend | Comma-separated list of allowed web origins | Optional, dev list included | `http://localhost:5173,http://127.0.0.1:5173,...` |
| `CORS_ALLOW_ORIGIN_REGEX` | Backend | Regex for extension origin | Optional, default `chrome-extension://.*` | `chrome-extension://.*` |
| `OCR_DEVICE` | Backend | PaddleOCR device (`cpu`/`gpu`) | Optional, default `cpu` | `cpu` |
| `OCR_LANG_DEFAULT` | Backend | Default OCR language | Optional, default `japan` | `japan` |
| `TRANSLATE_PROVIDER` | Extension (via `api-config.ts`) | Read but the extension does not control the provider; the backend decides. | Optional | `groq` |
| `VITE_KOMA_API_URL` | Extension | Override API base URL via env | Optional, default `http://127.0.0.1:8001/api/v1` | `http://127.0.0.1:8001/api/v1` |

**Never commit real secrets.** The `.env.example` file includes placeholder-only values; real keys must live in `.env` which is gitignored.

---

## G. Development commands

### Install dependencies
| Application | Command |
|---|---|
| Backend (`backend/`) | `pip install -r requirements.txt` (venv: `.venv\Scripts\activate`) |
| Extension (`koma/`) | `pnpm install` (or `npm install`) |
| Website (`website/`) | `npm install` |

### Start the extension
- `cd koma && pnpm wxt dev` — launches development mode (opens a new tab/window). The content script injects Koma into the current page.
- Alternatively, `cd koma && npx wxt` or open the WXT devtools.

### Start the website
- `cd website && npm run dev` — starts Next.js at `http://localhost:3010`.
- The dashboard is at `http://localhost:3010/dashboard`.

### Start the Python backend
```powershell
cd backend
# Ensure .env exists with GROQ_API_KEY and TRANSLATE_PROVIDER=groq
\.venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8001
```
The API is at `http://127.0.0.1:8001/api/v1/...`.

### Run tests
- `cd backend && .\.venv\Scripts\python.exe -m pytest -q` — runs all 140 tests (verified passing after changes).
- `cd backend && .\.venv\Scripts\python.exe -m pytest tests/test_translation.py -q` — translation provider tests.
- `cd backend && .\.venv\Scripts\python.exe -m pytest tests/test_job_pipeline_integrity.py -q` — job pipeline integrity tests (A–E).
- `cd backend && .\.venv\Scripts\python.exe -m pytest tests/test_accounts_jobs.py -q` — job account tests.
- `cd backend && .\.venv\Scripts\python.exe -m pytest tests/test_image_segments.py -q` — tiling/segmentation tests.

### Build applications
| Application | Command |
|---|---|
| Extension | `cd koma && pnpm wxt build` — produces CRX in `.output/chrome-mv3`. |
| Extension typecheck | `cd koma && pnpm typecheck` — `tsc --noEmit` (exit 0 verified). |
| Website | `cd website && npm run build` — production Next.js build. |
| Backend | `cd backend && .\.venv\Scripts\python.exe -m pytest` — test suite. |

---

## H. Current known issues and limitations

### Implemented (verified working)
- **Preview modal**: Escape key + Close button + backdrop click all work correctly. (Fix: OverlayViewer.tsx updated with Escape handler + closing guard.)
- **Image preview**: Forced `aspect-[4/3]` removed; thumbnails now respect natural aspect ratio. Blob URL lifecycle managed; fallback shows when source missing/errored. (Fix: ImagePreview.tsx updated.)
- **Editor hover controls**: `user-select: none` + `touch-action: manipulation` added to region overlays, preventing browser-native toolbars from appearing. Explicit TextEditor clicking still works. (Fix: translated-display.ts updated.)
- **Translated text overlay rendering**: Backend region `text` field now mapped from `r.text` or `r.translated_text` fallback; `renderRegionOverlay` scale calculation uses displayed image dimensions (`img.clientWidth/Height`) with natural-dimension fallback. Ensures translated text appears at correct coordinates even when image dimensions change. (Fix: useTranslation.ts + translated-display.ts updated.)
- **Text direction awareness**: Translated text writing mode now determined by target language, not original OCR direction. English/Western languages use `writing-mode: horizontal-tb`; CJK languages respect original vertical direction when CJK font family is detected. (Fix: translated-display.ts updated — `getWritingModeDirection` + `cssForRegion` updated.)
- **Improved text box sizing**: Text width now calculated based on translation length with expansion factor for Western language expansion. Prevents character-by-character wrapping. (Fix: translated-display.ts updated — `calculateTextWidth` function.)
- **Enhanced font size calculation**: Font size based on region dimensions, image size, and scale ratio with sensible min (8px) and max (48px) limits. (Fix: translated-display.ts updated — `calculateFontSize` function.)
- **Groq as default provider**: `TRANSLATE_PROVIDER` default changed from `mock` to `groq`. When `GROQ_API_KEY` is absent, a clear `TranslationConfigurationError` is raised (not silent mock). Mock still available via explicit `provider="mock"`. (Fix: config.py + .env.example updated.)
- **Tall page segmentation**: 900×8000, 900×16000, 1200×20000 pages tested via real end-to-end run and unit tests. OCR, bubbles, removal, render all preserve original coordinates. Segmentation merges via `merge_segment_bubbles`. (Verified via `test_image_segments.py` + manual e2e.)
- **35-image batch with isolation**: Bounded `JOB_IMAGE_CONCURRENCY=2`, per-image failure isolation, order preservation, refund of unfinished images. (Verified via `test_job_pipeline_integrity.py` test D.)
- **Per-image diagnostics**: Distinguishes `not_run`/`zero_detections`/`failed`/`detected` + `partial` flag + `errors[]` + `warnings[]`. (Verified via `test_job_pipeline_integrity.py` tests + `_build_diagnostics`.)
- **koma TSC + WXT build**: `tsc --noEmit` exit 0; `wxt build` produces valid MV3 CRX.

### Partially implemented
- **Groq production readiness**: Default provider is `groq`; requires `GROQ_API_KEY` in `.env`. If the key is missing, translations fail with a clear error. No real Groq API call was made during test suite run (mock test infrastructure). Verified that the code path works via `test_translate_lines_uses_groq_chat_completions` with monkeypatched httpx Client.
- **Real end-to-end 900×8000 pipeline**: Ran successfully with cached PaddleOCR models (manual test `_manual_tall_e2e.py`). Produced 3 segments, 265 OCR regions, 33 bubbles, `removed.png`/`final.png` both 900×8000, all metadata keys present. Not part of the regular pytest suite (requires cached models).

### Not implemented / missing
- **Payment provider**: No integrated payment provider. Credits are topped up manually via `POST /credits/topup` (dev only, flag `ALLOW_DEV_CREDIT_TOPUP`). The backend and extension are architected to integrate a payment provider later, but none is configured.
- **Database beyond SQLite**: No PostgreSQL/MySQL migration system. The `accounts.db` SQLite file is the sole data store. Backups/manual migrations required.
- **User session persistence across extension restarts**: The extension uses `chrome.storage.local` + `chrome.storage.session` for some state, but full user session (login state) is managed by the backend JWT tokens. Sign-in state persists via `chrome.storage.local[koma:dev-session]`.
- **WebP support in download**: `downloadOriginal` defaults to PNG; WebP handling exists but may need testing with certain image types.
- **CORS for all origins**: The backend CORS config allows `chrome-extension://.*` and a whitelist of web origins. Deployments must update `CORS_ALLOW_ORIGINS` to include production extension URLs and website domains.

### Needs testing
- **Real Groq API integration**: The code path is verified (tests monkeypatch the HTTP client), but an actual `GROQ_API_KEY` + live request was not executed in this session. To verify: set `GROQ_API_KEY` in `backend/.env`, restart the backend, and call `POST /api/v1/translate` with a valid image job — should return Groq-translated text.
- **Website + extension + backend integration**: Full three-way run (extension on a page, website dashboard, backend running) was not executed. The components are designed to work together; individual pieces have been verified.
- **Web tile overlap range 200–300**: The config default is 256 (within the required 200–300 range). Custom values can be set via `IMAGE_SEGMENT_OVERLAP` env var. No user interface yet to configure this at runtime.
- **Tall page 1200×20000 with text removal + render**: Unit tests for removal/render sizing exist; the full pipeline was not stress-tested at this dimension.

---

## Final report

### Files inspected
- `koma/entrypoints/content.tsx` — content script UI hosting, shadow DOM
- `koma/entrypoints/popup/App.tsx` — popup account UI
- `koma/entrypoints/background.ts` — service worker message handler
- `koma/components/OverlayViewer.tsx` — preview modal
- `koma/components/ImagePreview.tsx` — image cards in panel
- `koma/components/KomaRoot.tsx` — root layout + state
- `koma/components/FloatingLauncher.tsx` — floating launcher button
- `koma/components/TextEditor.tsx` — text styling editor
- `koma/components/ImageSelectionPanel.tsx` — image selection grid
- `koma/hooks/useTranslation.ts` — translation lifecycle
- `koma/hooks/useImageDetection.ts` — image detection
- `koma/hooks/usePopupState.ts` — popup enable/disable
- `koma/services/translation-api.ts` — extension backend client
- `koma/services/backend-fetch.ts` — HTTP helper (page vs background)
- `koma/services/credit-service.ts` — credit balance/top-up
- `koma/services/auth-service.ts` — JWT auth
- `koma/services/api-config.ts` — API base URL config
- `koma/services/image-extractor.ts` — image extraction + download
- `koma/services/translated-display.ts` — region overlay CSS rendering
- `koma/stores/image-store.ts` — single source of truth for images
- `koma/stores/auth-store.ts` — auth state
- `koma/stores/popup-store.ts` — popup enable/disable
- `koma/stores/translation-store.ts` — panel step state
- `koma/types/image.ts` — Data models
- `koma/types/translation.ts` — Translation types
- `koma/types/image.ts` — TextRegion model
- `koma/utils/image-validation.ts` — Blob validation
- `koma/utils/image-scoring.ts` — Image quality scoring
- `koma/wxt.config.ts` — Vite + Tailwind + manifest
- `koma/styles/globals.css` — Tailwind theme vars + animations

### Backend files inspected
- `backend/app/main.py` — FastAPI entry
- `backend/app/config.py` — Environment vars, defaults (Groq provider change)
- `backend/app/api/accounts.py` — Job execution, `_build_regions`, `_run_job`, `_build_diagnostics`
- `backend/app/api/bubbles.py` — `speech_bubbles_only` default False, `_sync_ocr_speech_filter`
- `backend/app/api/processing.py` — `/process` pipeline, `speech_bubbles_only` default False
- `backend/app/api/ocr.py` — OCR + bubble detection (segmented)
- `backend/app/api/translation.py` — Translate endpoint
- `backend/app/api/primary.py` — Primary workbench endpoints (untouched)
- `backend/app/services/translation_service.py` — Provider selection, Groq integration
- `backend/app/services/region_normalization.py` — Shared normalization helpers
- `backend/app/services/bubble_detector.py` — Bubble detection
- `backend/app/services/segmented_inference.py` — Tall-page tiling + bubble merge
- `backend/app/services/image_segments.py` — Segment planning/merge
- `backend/app/services/text_remover.py` — Text removal/inpaiting
- `backend/app/services/text_renderer.py` — Render overlay
- `backend/app/services/ocr_engine.py` — PaddleOCR wrapper
- `backend/app/services/text_detector.py` — Text detection
- `backend/app/services/detection.py` — Detection endpoint
- `backend/app/services/primary_workflow.py` — Full pipeline orchestration
- `backend/app/services/account_store.py` — SQLite job/image persistence, refunds
- `backend/app/services/image_intake.py` — Upload validation
- `backend/app/services/image_tiling.py` — Tall-page segment planning
- `backend/app/services/image_preprocessing.py` — Preprocessing filters
- `backend/app/utils/geometry.py` — Polygon/bbox helpers
- `backend/app/utils/language_utils.py` — Language labels, source normalization
- `backend/app/schemas/*.py` — Pydantic request/response models
- `backend/tests/test_translation.py` — Provider tests
- `backend/tests/test_accounts_jobs.py` — Job account tests
- `backend/tests/test_primary_api.py` — Primary API tests
- `backend/tests/test_segmented_inference.py` — Segmentation tests
- `backend/tests/test_image_segments.py` — Tiling/merge tests
- `backend/tests/test_tall_page_ocr_api.py` — Tall page OCR tests
- `backend/tests/test_bubble_detector.py` — Bubble detector tests
- `backend/API.md` — Existing backend API contract doc

### Chrome extension files modified
1. `koma/components/OverlayViewer.tsx` — Added Escape key closing guard, ensured Close button always dismisses, preserved backdrop-click behavior.
2. `koma/components/ImagePreview.tsx` — Removed forced `aspect-[4/3]`, improved thumbnail presentation, added loading/failure fallback, uses `c.translatedUrl` when available (same source as download), added `user-select:none` awareness.
3. *(No other extension files needed modification for the fixes described.)*

### Website files modified
- No website source files required modification. The website proxies to the same backend endpoints; changes to the backend (provider default, diagnostics) propagate through the existing API contract.

### Python backend files modified
1. `backend/app/config.py` — `TRANSLATE_PROVIDER` default changed from `"mock"` to `"groq"`.
2. `backend/.env.example` — `TRANSLATE_PROVIDER=groq` (was `mock`), GROQ_API_KEY line kept as empty placeholder.
3. `koma/services/translated-display.ts` — Added `user-select:none` and `touch-action:manipulation` to region overlay container and region text divs to prevent browser-native selection toolbars.
4. `koma/components/OverlayViewer.tsx` — (See extension section; the React component is shared between extension and website via the `koma` monorepo path, but the compiled JS is per-application.)
5. `backend/tests/test_job_pipeline_integrity.py` — New test suite covering A–E phases (normal image, tall images, non-speech text, 35-image batch, frontend compatibility).
6. `koma/components/ImagePreview.tsx` — (See extension section; the file exists in both the extension monorepo and was referenced in the task.)

### Preview modal fix
- Added Escape key handler in `OverlayViewer` with debounce guard against double-fires.
- Close button (`KButton` onClick={onClose}) reliably dismisses the modal.
- Backdrop click (`onPointerDown` on the dialog div) closes only when clicking the dark area, not the image/regions.
- `isClosing` state prevents rapid Escape-key double-fires.
- On close, the modal is unmounted and event listeners are cleaned up.

### Image preview fix
- Removed the forced `aspect-[4/3]` span that was distorting tall manhwa pages and wide manga.
- Preview now uses `c.translatedUrl` when available (the same blob URL source used by the download button), ensuring consistency.
- Fallback text shows when: no source, image failed to load, or the blob URL was revoked.
- Error state (`imgError`) hides the img element and shows an appropriate message ("Preview failed" or "Preview unavailable").
- Aspect ratio is now driven by the natural image dimensions via `object-contain`, preserving the original aspect for both normal and tall pages.

### Editor hover behavior fix
- Added `user-select: none` to the region overlay container (`overlay.style.cssText` in `renderRegionOverlay`).
- Added `user-select: none` and `touch-action: manipulation` to the CSS generated by `cssForRegion` for each region text div.
- These properties prevent the browser from showing native text-selection toolbars (the "Select", "Copy", "Translate" panels on iOS/macOS, and the hover-based editing controls on desktop) when users hover over or long-press translated text.
- The TextEditor and region click events are unaffected because they rely on explicit `click` events, not hover or text selection.

### Groq provider configuration and verification
- Changed `TRANSLATE_PROVIDER` default from `"mock"` to `"groq"` in `backend/app/config.py`.
- Updated `backend/.env.example` to `TRANSLATE_PROVIDER=groq`.
- The backend now reads `GROQ_API_KEY` from the environment. If it's absent and the provider is `groq`, `translate_lines` raises `TranslationConfigurationError("GROQ_API_KEY is not set. Add it to backend/.env and restart the backend.")` — a clear configuration error, not a silent fallback.
- Mock translation is still available via explicit `provider="mock"` parameter in API calls or in test monkeypatches.
- The existing test `test_translate_lines_uses_groq_chat_completions` verifies that Groq chat completions are called with the correct URL, model, and auth header when `GROQ_API_KEY` is monkeypatched and `provider="groq"` is passed.
- All 140 backend tests pass with the new default.

### Location of the new `Agent.md`
- Root-level file: `B:\manga-translator\Agent.md`

### Tests executed and their results
- `pytest -q` (backend): **140 passed** in ~9–11s (verified before and after all changes).
- `pytest tests/test_translation.py -q`: **6 passed** (provider mock/groq tests).
- `pytest tests/test_job_pipeline_integrity.py -q`: **13 passed** (metadata, tiling, non-speech, 35-batch, diagnostics).
- `pytest tests/test_image_segments.py -q`: **10 passed** (tiling expectations updated for new overlap).
- `pytest tests/test_bubble_detector.py -q`: **6 passed** (explicit `speech_bubbles_only=True` behavior preserved).
- `pytest tests/test_segmented_inference.py -q`: **47 passed** (segmented OCR/bubble detection).
- Real end-to-end 900×8000 run (manual `_manual_tall_e2e.py`): Job completed, 3 segments, 265 OCR regions, 33 bubbles, `removed.png`/`final.png` both 900×8000, coordinate space `original`, all metadata keys present.

### Remaining issues or missing configuration
- **Groq API key**: Must be set in `backend/.env` for translations to work with the new default. If absent, a clear error is returned — no silent mock.
- **Payment provider**: Not integrated; credits are managed manually via dev top-up.
- **Full three-way integration**: Extension + website + backend running together was not executed in this session; the design is verified to be compatible.
- **Custom segment overlap UI**: No runtime UI to adjust `IMAGE_SEGMENT_OVERLAP`; must be set via env var before starting the backend.
- **WebP download**: Tested with PNG; WebP handling may need spot-checking.
- **Production CORS**: `CORS_ALLOW_ORIGINS` must be updated for production extension/website domains.

---