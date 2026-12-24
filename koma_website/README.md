# Koma — Website

Premium dark landing page + account site for **Koma**, the manhwa image
translation Chrome extension. Next.js (App Router) + TypeScript + Tailwind CSS 4
+ Motion + Supabase Auth/Postgres + Dodo Payments.

The design tokens (`#111114` bg, `#1A1A20` panel, `#A78BFA` accent, `#F4F4F5`
text) are copied from the extension (`../koma/styles/globals.css`) so the site
and the extension look like one product. This website never stores comic
images — translation still runs in the extension + FastAPI backend
(`../backend`), which are untouched by this change.

## Pages

| Route | Purpose |
|---|---|
| `/` | Landing: hero + extension demo, features, how-it-works, supported content, **pricing**, FAQ, CTA |
| `/pricing` anchors to `/#pricing` on the home page | — |
| `/account` | Simple account page: Google profile, credit balance, subscription, actions (buy/renew, manage, sign out, delete). Redirects to sign-in when logged out |
| `/login` | Google sign-in only (Supabase OAuth) |
| `/terms` | Terms and Conditions |
| `/privacy` | Privacy Policy |

Old `/dashboard`, `/settings`, `/credits` routes redirect to `/account`.

## Purchase funnel

Pricing card → `POST /api/checkout`

- signed out → `401 { loginUrl }` → Google sign-in → OAuth callback →
  `GET /api/checkout/continue?plan=…` → Dodo hosted checkout
- signed in → Dodo hosted checkout directly

Credits are granted **only** by the verified Dodo webhook
(`POST /api/webhooks/dodo`), never by checkout creation or the browser
return redirect. Idempotency is enforced twice:

1. `processed_webhooks.webhook_id` (primary key) — duplicate deliveries are
   acknowledged without re-processing; failed processing removes the claim
   so Dodo's retry reprocesses.
2. `credit_transactions.payment_reference` UNIQUE (`pay:<payment_id>`) — a
   payment can grant credits at most once even across different events.

## Setup

1. **Supabase**: create a project, enable the **Google** provider under
   Authentication → Providers, then run
   [`supabase/migrations/0001_initial.sql`](supabase/migrations/0001_initial.sql)
   in the SQL editor. Add the redirect URL
   `http://localhost:3010/auth/callback` (and your production equivalent)
   under Authentication → URL Configuration.
2. **Dodo Payments**: create one monthly subscription product per plan,
   then configure a webhook endpoint pointing at
   `https://<your-domain>/api/webhooks/dodo` (at least: `payment.succeeded`,
   `payment.failed`, `subscription.*`, `refund.succeeded`).
3. Copy `.env.example` to `.env.local` and fill in the values.
4. `npm install && npm run dev` → http://localhost:3010

`GET /api/health` reports which pieces are configured (booleans only, no
secrets) — handy for checking a deployment.

### Not configured yet? That's visible, not hidden

- No Supabase env vars → sign-in/account show a clear setup notice; the
  marketing pages still render.
- No Dodo product IDs → purchase buttons explain checkout isn't configured
  instead of faking a checkout.
- Production pricing lives in `lib/plans.ts`: Basic $6.99/mo (3,000 credits),
  Plus $14.99/mo (9,000), Pro $26/mo (16,000); 1 credit = 1 successfully
  translated image. Adjust `NEXT_PUBLIC_KOMA_PLAN_<ID>_PRICE/CREDITS` env vars
  only if pricing changes, together with the matching Dodo products
  (`DODO_PRODUCT_BASIC/PLUS/PRO`). Note: the site copy describes top-up
  purchases as available, but a top-up checkout flow (Dodo one-time products
  + webhook handling for one-time payments) is not wired yet — add it before
  advertising a specific top-up button.

## Security notes

- Credit/subscription writes happen only server-side with the service-role
  key (`lib/supabase/admin.ts`); RLS lets users read only their own rows and
  the SQL migration revokes direct client writes to financial tables.
- Webhook signatures are verified with the Dodo SDK (`webhooks.unwrap`)
  over the raw request body before any state changes.
- Look for `[support email to be added]`, `[legal operator name…]`,
  `[operating jurisdiction to be added]`, and `[minimum age…]` placeholders
  in `/terms` and `/privacy` before launch — set `NEXT_PUBLIC_SUPPORT_EMAIL`
  and replace the operator/jurisdiction constants in both pages.
- **Image-retention requirement:** inspect before claiming more than the
  Privacy Policy currently says. Verified 2026-12-23: the FastAPI backend
  stores uploads/outputs under `backend/uploads|outputs/<image_id>/` and has
  a manual delete endpoint (`LocalStore.delete_image`) but **no automatic
  retention/cleanup sweep**; logs go to stdout (retention is whatever the
  hosting platform does). The legal pages therefore promise no fixed period
  and no immediate deletion. To strengthen the claim, implement and enable
  automatic cleanup of expired processing files in the backend, then update
  section 3/9 of the Privacy Policy to match the configured period.
