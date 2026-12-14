import { NextResponse } from "next/server";
import {
  applyTokenCookies,
  backendAuthed,
  backendDetail,
  summarizeJobs,
  type BackendJob,
} from "@/lib/backend";

/**
 * Dashboard data comes from the FastAPI backend (signed-in user via cookie):
 * balance from /me, recent activity and usage counts from /jobs. The old
 * fake actions (translate/topup/reset) are gone — translations happen in the
 * extension against the backend, and top-ups use the backend testing endpoint.
 */
export async function GET() {
  const [me, jobs] = await Promise.all([
    backendAuthed<{ user: { id: string; email: string }; credits: number }>("/me"),
    backendAuthed<{ jobs: BackendJob[] }>("/jobs"),
  ]);
  if (me.status === 401) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  if (me.status !== 200) {
    return NextResponse.json(
      { error: backendDetail(me.data, "Failed to fetch dashboard data") },
      { status: me.status }
    );
  }
  const jobList = jobs.status === 200 ? jobs.data.jobs : [];
  const response = NextResponse.json({
    user: me.data.user,
    userInfo: {
      credits: me.data.credits,
      ...summarizeJobs(jobList),
    },
    recentActivity: jobList.slice(0, 10).map((job) => ({
      id: job.job_id,
      jobId: job.job_id,
      imageId: "",
      targetLang: job.target_lang,
      imageCount: job.image_count,
      status: job.status,
      success: job.status === "completed",
      timestamp: job.created_at,
    })),
  });
  applyTokenCookies(response, me.tokens ?? jobs.tokens);
  return response;
}

export async function POST() {
  return NextResponse.json(
    {
      error:
        "This endpoint is read-only. Translations run in the Chrome extension against the backend; credits are managed on the Credits page.",
    },
    { status: 405 }
  );
}
