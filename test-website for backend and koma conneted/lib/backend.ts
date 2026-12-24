import { cookies } from "next/headers";
import { getSettings } from "./store";

/**
 * Server-side client for the FastAPI backend — the single source of truth
 * for users, credits and translation jobs. Browser code never talks to the
 * backend directly and never sees backend credentials; it only calls this
 * website's own /api routes, which forward the signed-in user's tokens
 * (httpOnly cookies) server-side.
 *
 * Access tokens are short-lived (15 min): on a 401 the refresh cookie is
 * exchanged once for a new pair (rotation) and the request retried; the
 * caller applies any rotated tokens to its response cookies.
 */

export const ACCESS_COOKIE = "koma_access";
export const REFRESH_COOKIE = "koma_refresh";

const ACCESS_MAX_AGE = 15 * 60;
const REFRESH_MAX_AGE = 30 * 24 * 60 * 60;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface BackendResult<T = unknown> {
  status: number;
  data: T;
  tokens?: TokenPair;
}

interface ErrorBody {
  detail?: string;
  error?: { message?: string };
}

export function backendDetail(data: unknown, fallback: string): string {
  const body = data as ErrorBody | null;
  return body?.detail ?? body?.error?.message ?? fallback;
}

async function callBackend(
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {}
): Promise<{ status: number; data: unknown }> {
  const base = getSettings().backendUrl.replace(/\/$/, "");
  try {
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as unknown;
    return { status: res.status, data };
  } catch {
    return { status: 502, data: { detail: `Cannot reach backend at ${base}` } };
  }
}

/** Unauthenticated backend call (login/register/refresh/health-style). */
export function backendPublic<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<BackendResult<T>> {
  return callBackend(path, init).then(({ status, data }) => ({ status, data: data as T }));
}

/**
 * Authenticated backend call using the request cookies, with one automatic
 * refresh-and-retry on 401. Returns status 401 when unauthenticated.
 */
export async function backendAuthed<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<BackendResult<T>> {
  const jar = await cookies();
  const access = jar.get(ACCESS_COOKIE)?.value;
  let result = await callBackend(path, { ...init, token: access });
  if (result.status !== 401) return { ...result, data: result.data as T };

  const refreshToken = jar.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) return { status: 401, data: result.data as T };

  const refreshed = await callBackend("/auth/refresh", {
    method: "POST",
    body: { refresh_token: refreshToken },
  });
  if (refreshed.status !== 200) return { status: 401, data: refreshed.data as T };
  const tokens = refreshed.data as { access_token: string; refresh_token: string };
  const pair: TokenPair = { accessToken: tokens.access_token, refreshToken: tokens.refresh_token };

  result = await callBackend(path, { ...init, token: pair.accessToken });
  return { status: result.status, data: result.data as T, tokens: pair };
}

/** Authenticated multipart POST (image uploads) with the same one-shot
 * refresh-and-retry as backendAuthed. Returns the backend JSON body. */
export async function backendAuthedForm<T = unknown>(
  path: string,
  form: FormData
): Promise<BackendResult<T>> {
  const jar = await cookies();
  const call = async (token?: string) => {
    const base = getSettings().backendUrl.replace(/\/$/, "");
    try {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
        cache: "no-store",
      });
      return { status: res.status, data: (await res.json().catch(() => ({}))) as unknown };
    } catch {
      return { status: 502, data: { detail: `Cannot reach backend at ${base}` } };
    }
  };
  let result = await call(jar.get(ACCESS_COOKIE)?.value);
  if (result.status !== 401) return { ...result, data: result.data as T };
  const refreshToken = jar.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) return { status: 401, data: result.data as T };
  const refreshed = await callBackend("/auth/refresh", {
    method: "POST",
    body: { refresh_token: refreshToken },
  });
  if (refreshed.status !== 200) return { status: 401, data: refreshed.data as T };
  const tokens = refreshed.data as { access_token: string; refresh_token: string };
  const pair: TokenPair = { accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
  result = await call(pair.accessToken);
  return { status: result.status, data: result.data as T, tokens: pair };
}

/** Authenticated binary GET (translated result images) with refresh-retry. */
export async function backendAuthedBytes(
  path: string
): Promise<{ status: number; contentType: string; bytes?: ArrayBuffer; data?: unknown; tokens?: TokenPair }> {
  const jar = await cookies();
  const call = async (token?: string) => {
    const base = getSettings().backendUrl.replace(/\/$/, "");
    try {
      const res = await fetch(`${base}${path}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: "no-store",
      });
      if (res.status >= 200 && res.status < 300) {
        return { status: res.status, contentType: res.headers.get("content-type") ?? "image/png", bytes: await res.arrayBuffer() };
      }
      return { status: res.status, contentType: "application/json", data: await res.json().catch(() => ({})) };
    } catch {
      return { status: 502, contentType: "application/json", data: { detail: `Cannot reach backend at ${base}` } };
    }
  };
  let result = await call(jar.get(ACCESS_COOKIE)?.value);
  if (result.status !== 401) return result;
  const refreshToken = jar.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) return result;
  const refreshed = await callBackend("/auth/refresh", {
    method: "POST",
    body: { refresh_token: refreshToken },
  });
  if (refreshed.status !== 200) return { ...result, status: 401, data: refreshed.data };
  const tokens = refreshed.data as { access_token: string; refresh_token: string };
  const pair: TokenPair = { accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
  result = await call(pair.accessToken);
  return { ...result, tokens: pair };
}

export function applyTokenCookies(
  response: { cookies: { set: (name: string, value: string, opts: Record<string, unknown>) => void } },
  tokens?: TokenPair
): void {
  if (!tokens) return;
  const base = {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: process.env.NODE_ENV === "production",
  };
  response.cookies.set(ACCESS_COOKIE, tokens.accessToken, { ...base, maxAge: ACCESS_MAX_AGE });
  response.cookies.set(REFRESH_COOKIE, tokens.refreshToken, { ...base, maxAge: REFRESH_MAX_AGE });
}

export function clearTokenCookies(
  response: { cookies: { set: (name: string, value: string, opts: Record<string, unknown>) => void } }
): void {
  const base = {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: 0,
  };
  response.cookies.set(ACCESS_COOKIE, "", base);
  response.cookies.set(REFRESH_COOKIE, "", base);
}

/** One translation job as returned by the backend's GET /jobs. */
export interface BackendJob {
  job_id: string;
  status: string;
  target_lang: string;
  source_lang?: string | null;
  image_count: number;
  created_at: string;
  finished_at?: string | null;
}

/** Display counts derived from the job list (presentation aggregation only;
 * balances and charges always come from the backend). */
export function summarizeJobs(jobs: BackendJob[]): {
  translatedImages: number;
  successfulTranslations: number;
  failedTranslations: number;
} {
  let translatedImages = 0;
  let successfulTranslations = 0;
  let failedTranslations = 0;
  for (const job of jobs) {
    translatedImages += job.image_count;
    if (job.status === "completed") successfulTranslations += job.image_count;
    else if (job.status === "completed_with_errors" || job.status === "failed") {
      failedTranslations += job.image_count;
    }
  }
  return { translatedImages, successfulTranslations, failedTranslations };
}

export async function readRefreshCookie(): Promise<string | undefined> {
  const jar = await cookies();
  return jar.get(REFRESH_COOKIE)?.value;
}
