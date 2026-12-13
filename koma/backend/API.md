# Koma Backend API Contract

Base URL (local dev): `http://127.0.0.1:8000` — extension defaults to
`/api/v1` under it. All endpoints below are under `/api/v1` unless noted.
Auth: `Authorization: Bearer <token>` (Supabase access token, or dev-auth JWT).

There was no pre-existing backend in this workspace, so this file defines the
contract the extension is built against. No other endpoints are assumed.

## Health
`GET /health` → `{status, supabase, dodo_configured}`

## Auth
- `POST /auth/register {email,password}` → `{access_token, token_type, user{id,email}}`
  (dev-auth mode only; 400 when Supabase mode is on)
- `POST /auth/login {email,password}` → same shape (401 on bad credentials)
- `GET /me` → `{user:{id,email}, credits}` (401 if unauthenticated/expired)

## Credits
- `GET /credits/estimate?image_count=N` →
  `{balance, image_count, estimated_cost, cost_per_image}`
  `estimated_cost`/`cost_per_image` are backend-owned rules
  (`KOMA_COST_PER_IMAGE`, default 10; signup grant `KOMA_SIGNUP_CREDITS`, default 100).
  The extension never invents costs; it displays `null` values as "—".
- Credits are deducted server-side at job creation, and refunded for images
  that fail or are cancelled before completion.

## Translation jobs
- `POST /jobs` (multipart: `images` files…, `target_lang`)
  → `TranslationJob`. Source language is **never** sent; the backend detects it.
  402 when credits are insufficient.
- `GET /jobs/{id}` → `TranslationJob`:
  ```
  {job_id, status, target_lang, source_lang,
   images:[{image_id,status,progress,error?,result_url?,regions?}],
   credits_remaining, error?}
  ```
  Job status: `queued|processing|completed|completed_with_errors|failed|cancelled`
  Image status: `queued|preprocessing|detecting|ocr|translating|rendering|done|failed`
  `regions[]`: `{id,text,x,y,width,height,font_size}` in natural-image pixels.
- `POST /jobs/{id}/cancel` → cancels and refunds unfinished images.
- `POST /jobs/{id}/retry` → new job containing only the failed images of that job
  (422 if none failed; 402 if credits insufficient).
- `GET /jobs` → `{jobs:[{job_id,status,target_lang,source_lang,image_count,created_at}]}` (history)
- `GET /jobs/{id}/results/{image_id}` → translated image (PNG), owner-only.

## Payments (Dodo — integration point)
- `POST /payments/dodo/checkout {pack_id}` → `{checkout_url}`.
  Returns 503 until `DODO_PAYMENTS_API_KEY` + `DODO_PACK_PRODUCTS` are set.
- `POST /payments/dodo/webhook` — HMAC-SHA256 signature check
  (`DODO_WEBHOOK_SECRET`); credits the pack on success events. **Verify the
  exact signing scheme against current Dodo docs before production use.**
  Returns 503 until configured. No secrets ever ship in the extension.

## Translation pipeline (server-side, `app/pipeline.py`)
Preprocess (Pillow autocontrast) → OCR (pytesseract) → script-based source
language detection (JP/KR/ZH/EN) → translate (deep-translator) → clean +
render translated text (Pillow).

Optional dependencies are **not** in `requirements.txt` by default:
```
pip install pytesseract deep-translator   # plus the Tesseract binary (tesseract-ocr)
```
While they are missing, each image fails with an explicit
"OCR/translation engine is not configured on the server" error — the backend
never fabricates translated results.

## Run
```
cd backend
python -m venv .venv && .venv\Scripts\activate   # Windows
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```
