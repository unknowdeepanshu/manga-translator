# Koma Manga Translator — Website

Next.js (App Router) SaaS dashboard for the Koma manga translator. This site
manages **accounts, credits, usage history and settings**. It does **not**
translate images:

- **Chrome extension** (`../koma`) — detects/selects images in the browser,
  sends translation requests, shows progress and translated results. It talks
  to the backend directly (`http://127.0.0.1:8001/api/v1` by default).
- **Python backend** (`../backend`, FastAPI) — runs OCR/translation jobs and
  is the source of truth for job processing status. This website only probes
  its `GET /api/v1/health` endpoint (server-side, via `/api/health`).
- **This website** — account sign-in (proxied to the backend), credit balance/history,
  translation activity, and connection settings.

## Routes

| Route       | Type            | Purpose                                   |
| ----------- | --------------- | ------------------------------------------- |
| `/`         | Server          | Landing page                               |
| `/login`    | Server + client | Sign-in / register (same account as extension)  |
| `/dashboard`| Server + client | Credits, usage, recent activity, backend status |
| `/credits`  | Server + client | Balance, credit history, test top-up       |
| `/settings` | Server + client | Backend URL, connection test, credit tools |

Interactive parts are Client Components (`*-client.tsx`); each `page.tsx` is
a Server Component that only exports `metadata` and renders the client part.
Data is loaded in `useEffect` after mount, so the server HTML and the first
client render are identical (a loading skeleton) — no hydration mismatch.
Dates are formatted with UTC getters (`lib/format.ts`), never locale methods.

## API routes (server-side proxies to the FastAPI backend, `lib/backend.ts`)

Users, credits and jobs live **only** in the FastAPI backend (SQLite);
the website holds no user state. Sign-in stores the backend's tokens in
httpOnly cookies (`koma_access` 15 min + rotating `koma_refresh`) and the
proxy refreshes them transparently. The Chrome extension signs in to the
same backend with the same credentials — one account everywhere.

| Endpoint          | Notes                                                                 |
| ----------------- | --------------------------------------------------------------------- |
| `POST /api/auth`  | `login` / `register` / `check` / `logout` → backend `/auth/*`; sets cookies. |
| `GET /api/dashboard` | Backend `/me` + `/jobs` → `userInfo` + `recentActivity`. |
| `GET/POST /api/credits`   | Backend `/me` + `/credits/history` ledger; `POST {action:"topup"}` adds test credits via the backend. |
| `GET/POST /api/settings`  | Backend URL (`backendUrl`, server-side setting only). |
| `GET/POST /api/health`    | Proxies the real FastAPI `GET /health`; `reachable: false` when down. |

Backend URL: `BACKEND_API_URL` env (server-side), default
`http://127.0.0.1:8001/api/v1`; overridable on the Settings page.

## Hydration note

`suppressHydrationWarning` is set **only on `<html>`** in `app/layout.tsx`.
Browser extensions (e.g. focus-visible polyfills) add attributes such as
`js-focus-visible`/`data-js-focus-visible` to `<html>` before React hydrates;
the server cannot predict those, and the document root cannot be wrapped in
Suspense. Everything below `<html>` hydrates with full mismatch checking.

## Run

```bash
npm install
npm run dev     # http://localhost:3000
npm run build   # production build
npm run lint
```

The backend URL defaults to `http://127.0.0.1:8001/api/v1` and can be changed
on the Settings page (stored server-side in the in-memory settings).
