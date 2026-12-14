import type { CreditsData, DashboardData, HealthData } from "./types";

/**
 * Browser-side helpers for this website's own API routes. Authentication is
 * carried by httpOnly cookies set by /api/auth — browser code never handles
 * tokens (and must not: the FastAPI backend is the account authority).
 */

export class ApiStatusError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
    this.name = "ApiStatusError";
  }
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { headers: { "Content-Type": "application/json" }, signal });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiStatusError(res.status, body.error ?? `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export async function postJson<T>(
  url: string,
  body: Record<string, unknown>
): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, data: (await res.json()) as T };
}

export function fetchDashboard(signal?: AbortSignal): Promise<DashboardData> {
  return getJson<DashboardData>("/api/dashboard", signal);
}

export function fetchCredits(signal?: AbortSignal): Promise<CreditsData> {
  return getJson<CreditsData>("/api/credits", signal);
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthData> {
  return getJson<HealthData>("/api/health", signal);
}
