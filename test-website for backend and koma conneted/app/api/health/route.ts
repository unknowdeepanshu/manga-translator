import { NextResponse } from "next/server";
import { getSettings } from "@/lib/store";
import type { HealthData } from "@/lib/types";

/**
 * Proxies the Python FastAPI backend's GET /api/v1/health.
 *
 * The previous implementation returned a hardcoded copy of the backend's
 * module list with every module marked ready — so the dashboard reported
 * "connected" even when the backend was not running. Now an unreachable
 * backend is reported honestly as `reachable: false`.
 */

const TIMEOUT_MS = 3000;

async function probeBackend(): Promise<HealthData> {
  const { backendUrl } = getSettings();
  try {
    const res = await fetch(`${backendUrl.replace(/\/$/, "")}/health`, {
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        status: "disconnected",
        backend: "fastapi",
        reachable: false,
        modules: [],
        error: `Backend responded with ${res.status}`,
      };
    }
    const data = await res.json();
    return {
      status: typeof data.status === "string" ? data.status : "ok",
      backend: typeof data.backend === "string" ? data.backend : "fastapi",
      reachable: true,
      modules: Array.isArray(data.modules) ? data.modules : [],
      stats: data.stats,
    };
  } catch {
    return {
      status: "disconnected",
      backend: "fastapi",
      reachable: false,
      modules: [],
      error: `Cannot reach backend at ${backendUrl}`,
    };
  }
}

export async function GET() {
  return NextResponse.json(await probeBackend());
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  if (body.action === "refresh") {
    return NextResponse.json(await probeBackend());
  }
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
