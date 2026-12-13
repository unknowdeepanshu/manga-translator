# Koma — Manga translator

A lightweight Chrome extension (Manifest V3, WXT + React + TypeScript +
Tailwind CSS) that finds manga/manhwa/manhua images on the page you are
reading, lets you select which to translate, sends only those to a Python
FastAPI backend, and swaps the translated images into the page in place.

## How it works

1. Open a manga/manhwa website.
2. While the toolbar popup's **Floating popup** switch is ON (the default), a
   circular **Koma** launcher appears on the site (draggable; position
   remembered for the session). Logos, avatars, ads and small icons are
   filtered out of the *detected image* list, but they never hide the
   launcher. The panel and launcher move as one group: dragging either one
   carries the other along. Koma mounts as a fixed, click-through Shadow DOM
   host on `<html>` and never modifies the page's own elements or layout.
3. Click the launcher → compact panel with real previews of detected images.
   All are selected by default; toggle individual ones. **Auto detect** and
   **Rescan** re-scan (lazy-loaded and infinite-scroll images are picked up
   automatically via a MutationObserver). Each preview can **Download** the
   original or **Retry** a failed extraction. **Screenshot** hides the panel
   and lets you drag a rectangle over any visible region; confirming adds it
   to the selection list (also the fallback for protected images). The panel
   keeps its header/actions pinned at the top and the language + Translate
   bar pinned at the bottom (max height 80vh); only the image grid scrolls.
4. **Translate →** choose a target language (English default; source language
   is always detected by the backend), confirm the credit cost shown by the
   backend, and confirm.
5. Selected images are extracted (direct fetch → canvas → screenshot crop
   fallback for protected images), uploaded, and translated by the backend.
   Progress is shown per image; failures can be retried. Translated images
   replace the originals in place — toggle back to **Original** any time.
6. If the backend returns text regions, **Edit text** on a preview opens the
   minimal editor (text, font size −/+, font family, reset styling, save).
   Edits update the on-page overlay; backend region positions are preserved.

## Floating popup ON/OFF

The toolbar popup has a **Floating popup** switch:

- **ON** — the launcher/panel is available on every website. This is the
  default and is not based on URL, hostname, site content, or a blacklist.
- **OFF** — the content script removes the whole Shadow DOM host, so the
  page has no Koma UI and no detector/listener running. The backend and the
  popup's account features are unaffected.

The choice is stored in `chrome.storage.local` (`koma:popup-enabled`) and
synchronized with `chrome.storage.onChanged`, so changing it updates every
open tab immediately (no reload) and survives page reloads and browser
restarts. The content script also reads the value before attaching, so a tab
opened while OFF never injects the UI.

Why site containers used to cover the popup: a UI mounted inside `body`,
`#root`, `#__next`, or a transformed/overflow-hidden container inherits that
container's stacking context and clipping, and a React/Next re-render can
replace the container outright. Koma now mounts a dedicated host as a direct
child of `<html>` (`position:fixed`, `z-index:2147483647`,
`pointer-events:none`, Shadow DOM, styles forced with `!important`). A
MutationObserver watches only direct `<html>`/`<document>` children: if a site
removes the host, the same live host is reattached (never a duplicate), while
normal page-content churn is ignored.

## Extension

```bash
npm install
npm run build        # outputs .output/chrome-mv3
npm run typecheck
npm run dev          # WXT dev server with live reload
```

Load unpacked: `chrome://extensions` → Developer mode → **Load unpacked** →
`.output/chrome-mv3`. (Note: branded Google Chrome ignores
`--load-extension`; use Chromium/Edge or the Load unpacked button for
headless testing.)

Branding/icons: everything is a PNG under `public/icons` — no SVG is used or
shipped. `KomaLogo` (`components/ui.tsx`) renders `/icons/128_round.png`, the
selection check uses `/icons/check.png`, the credit glyph uses
`/icons/coin.png`, the popup favicon uses `/icons/icon-32.png`, and the Chrome
manifest icons are `icons/{16,32,48,128}.png`. The PNGs are exposed as
web-accessible resources so the in-page Shadow DOM can load them. To change an
icon, replace the PNG directly.

Configuration (`.env.local`, see `.env.example`):
- `VITE_KOMA_API_URL` — backend base URL (default `http://127.0.0.1:8000/api/v1`);
  can also be changed in the popup.
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` — when set, auth uses Supabase.
  Otherwise the local backend's dev-auth endpoints are used so the project
  runs end-to-end locally. Only the anon key is ever used client-side.

## Backend (Python/FastAPI)

```bash
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
pytest tests -q
```

The API contract is defined in [`backend/API.md`](backend/API.md) (there was
no pre-existing backend in this workspace). Highlights:

- Auth: Supabase token verification when `SUPABASE_URL`/`SUPABASE_ANON_KEY`
  are configured; otherwise local dev JWT auth (`KOMA_DEV_SECRET`).
- Credits: backend-owned rules (`KOMA_COST_PER_IMAGE`, default 10;
  `KOMA_SIGNUP_CREDITS`, default 100). Deducted server-side at job creation,
  refunded for failed/cancelled images. The extension never invents costs.
- Jobs: `POST /jobs` (multipart images + `target_lang` only — source language
  is backend-detected), polling `GET /jobs/{id}`, cancel, retry-failed,
  owner-only result downloads, and `GET /jobs` history.
- Dodo Payments: checkout/webhook endpoints are integration points and return
  `503` until `DODO_PAYMENTS_API_KEY` etc. are configured. No payment secrets
  in the extension.
- Pipeline (`app/pipeline.py`): Pillow preprocessing → OCR (pytesseract) →
  script-based source-language detection → translation (deep-translator) →
  clean + render. The OCR/translation deps are optional
  (`pip install pytesseract deep-translator` + the Tesseract binary); until
  they are installed, images fail with an explicit "engine not configured"
  error — the backend never fabricates results.

## Project layout

```
entrypoints/   background.ts (fetch proxy, screenshot, downloads)
               content.tsx (Shadow-DOM UI mount)
               popup/ (sign-in, credits, history, backend URL,
                       floating-popup ON/OFF switch)
components/    FloatingLauncher, ImageSelectionPanel, ImagePreview,
               TranslationSettings, TranslationProgress, TextEditor,
               CreditDisplay, KomaRoot
services/      image-detector (scoring + MutationObserver),
               image-extractor (direct/canvas/background/screenshot),
               screenshot-capture, translated-display,
               translation-api, credit-service, auth-service, api-config
hooks/         useImageDetection, useImageSelection, useTranslation
stores/        image-store, translation-store, auth-store,
               popup-store (persisted ON/OFF, chrome.storage sync)
types/ utils/ styles/globals.css (Koma design tokens)
backend/       FastAPI app, SQLite store, pipeline, tests, API.md
fixtures/      demo.html manga-like test page + generated pages,
               CDP helper scripts used for the headless E2E test
```

## Verification performed

- `npm run typecheck` and `npm run lint` (ESLint) — clean. `npm run build` — succeeds (MV3 output).
- `pytest backend/tests` — 6 passed (auth, estimate, job lifecycle,
  insufficient credits, unauthenticated, Dodo-unconfigured 503).
- Headless Chromium + the demo fixture page: launcher is present whenever the
  popup is ON (logo/avatar/ad filtered from the image list; normal,
  lazy-loaded, background-image and long-strip pages all detected); panel shows
  real previews; full flow
  sign-in → select → settings (real estimate) → translate (stub pipeline in
  `fixtures/run-backend-stub.py`, E2E only) → 4/4 done → images replaced
  in place with text-region overlays → original restored via toggle;
  text editing (text/font-size/font-family saved to the overlay);
  screenshot drag → preview → confirm adds a 5th candidate, cancel adds none;
  closing the panel leaves the site untouched.
- `fixtures/cdp-close.mjs`: real mouse input (CDP `Input.dispatchMouseEvent`)
  on the launcher, panel header and close button — dragging either the panel
  or the launcher moves both by the same delta, and the panel closes.
  Synthetic `.click()` bypasses pointer capture, which is how a broken close
  button previously went unnoticed.
- Compatibility fixtures (`fixtures/cdp-compat.mjs`): a reader site whose
  `<main>` contains the whole reader with fixed header/sidebar — Koma mounts
  on `<html>` as `position:fixed; pointer-events:none`, `<main>` and
  scrolling are unaffected; a 24-page site — header actions and the
  Translate bar stay visible while the grid scrolls (panel ≤ 80vh);
  a no-images page — launcher is still available (ON) and opens an empty
  panel with Auto detect.
- Toggle/visibility suite (`fixtures/cdp-toggle.mjs`): OFF removes the host in
  ~3 ms on the open tab and persists across reload; ON restores it without a
  reload; only one host ever exists; a simulated full-screen `#root`/`#__next`
  layout cannot cover it (real CDP clicks open the panel); deleting the host
  reattaches it; SPA re-renders and a full `<body>` replacement do not affect
  it; the launcher is clamped back on screen after a viewport resize.
- Live-site smoke test (`fixtures/cdp-live.mjs`): Google, GitHub, YouTube,
  ChatGPT and Manga Plus all show exactly one host on `<html>`, a visible
  launcher, and a real click opens the panel above the site's own layers.

## Known limitations / integration points

- Real OCR/translation requires installing the optional pipeline deps and
  Tesseract on the backend (see above).
- Supabase and Dodo are wired as integration points; production use needs
  real project keys and, for Dodo webhooks, verification of the exact signing
  scheme against current Dodo documentation.
- Screenshot fallback captures the visible tab and crops locally; only the
  crop is uploaded.
