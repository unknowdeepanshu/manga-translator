import { NextResponse } from "next/server";
import {
  applyTokenCookies,
  backendAuthed,
  backendDetail,
  summarizeJobs,
  type BackendJob,
} from "@/lib/backend";
import type { CreditEntry } from "@/lib/types";

/**
 * Credits come from the FastAPI backend ledger (/credits/history) — never
 * from website-local state. Top-up uses the backend's local-testing
 * endpoint (no payment provider in this environment).
 */
interface LedgerEntry {
  id: string;
  amount: number;
  type: CreditEntry["type"];
  kind?: string;
  job_id?: string | null;
  timestamp: string;
  description: string;
}

export async function GET() {
  const [me, estimate, ledger, jobs] = await Promise.all([
    backendAuthed<{ user: { id: string; email: string }; credits: number }>("/me"),
    backendAuthed<{ cost_per_image: number }>("/credits/estimate?image_count=1"),
    backendAuthed<{ history: LedgerEntry[] }>("/credits/history"),
    backendAuthed<{ jobs: BackendJob[] }>("/jobs"),
  ]);
  if (me.status === 401) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  if (me.status !== 200) {
    return NextResponse.json(
      { error: backendDetail(me.data, "Failed to fetch credits data") },
      { status: me.status }
    );
  }
  const counts = summarizeJobs(jobs.status === 200 ? jobs.data.jobs : []);
  const response = NextResponse.json({
    user: me.data.user,
    credits: me.data.credits,
    balance: me.data.credits,
    costPerImage: estimate.status === 200 ? estimate.data.cost_per_image : 0,
    translatedImages: counts.translatedImages,
    successfulTranslations: counts.successfulTranslations,
    failedTranslations: counts.failedTranslations,
    history:
      ledger.status === 200
        ? ledger.data.history.map((row) => ({
            id: row.id,
            amount: row.amount,
            type: row.type,
            kind: row.kind,
            jobId: row.job_id ?? null,
            timestamp: row.timestamp,
            description: row.description,
          }))
        : [],
  });
  applyTokenCookies(response, me.tokens ?? estimate.tokens ?? ledger.tokens ?? jobs.tokens);
  return response;
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const { action, amount } = body as { action?: string; amount?: number };

  if (action !== "topup") {
    return NextResponse.json({ error: "Unknown action" }, { status: 405 });
  }
  const topup = await backendAuthed<{ balance: number; message?: string }>("/credits/topup", {
    method: "POST",
    body: { amount: amount ?? 100 },
  });
  if (topup.status === 401) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  if (topup.status !== 200) {
    return NextResponse.json(
      { error: backendDetail(topup.data, "Top-up failed") },
      { status: topup.status }
    );
  }
  const response = NextResponse.json({
    success: true,
    balance: topup.data.balance,
    message: topup.data.message,
  });
  applyTokenCookies(response, topup.tokens);
  return response;
}
