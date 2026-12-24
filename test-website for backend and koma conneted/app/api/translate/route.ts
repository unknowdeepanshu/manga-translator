import { NextResponse } from "next/server";
import {
  applyTokenCookies,
  backendAuthed,
  backendAuthedBytes,
  backendAuthedForm,
  backendDetail,
} from "@/lib/backend";

/**
 * Direct image-upload translation for testing, using the exact same backend
 * pipeline as the Chrome extension: this route only forwards the uploaded
 * files (multipart) to POST /api/v1/jobs with the signed-in user's cookies,
 * then proxies job status and result images. No image processing happens
 * in Next.js.
 *
 * POST  /api/translate            multipart images[] + target_lang → job view
 * GET   /api/translate?jobId=…    job status (polling)
 * GET   /api/translate?jobId=…&imageId=…&result=1   translated image bytes
 */

interface JobView {
  job_id: string;
  status: string;
  credits_remaining?: number;
  images: Array<{ image_id: string; status: string; progress: number; error?: string }>;
}

export async function POST(request: Request) {
  const incoming = await request.formData().catch(() => null);
  if (!incoming) {
    return NextResponse.json({ error: "Expected multipart form upload" }, { status: 400 });
  }
  const form = new FormData();
  const files = incoming.getAll("images").filter((v): v is File => v instanceof File);
  if (files.length === 0) {
    return NextResponse.json({ error: "No images uploaded" }, { status: 400 });
  }
  for (const file of files) form.append("images", file, file.name);
  form.append("target_lang", String(incoming.get("target_lang") ?? "en"));

  const { status, data, tokens } = await backendAuthedForm<JobView>("/jobs", form);
  if (status === 401) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  if (status !== 200) {
    return NextResponse.json(
      { error: backendDetail(data, "Job creation failed") },
      { status }
    );
  }
  const response = NextResponse.json(data);
  applyTokenCookies(response, tokens);
  return response;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const jobId = params.get("jobId");
  const imageId = params.get("imageId");
  if (!jobId) {
    return NextResponse.json({ error: "jobId is required" }, { status: 400 });
  }

  if (params.has("result")) {
    if (!imageId) {
      return NextResponse.json({ error: "imageId is required" }, { status: 400 });
    }
    const { status, contentType, bytes, data, tokens } = await backendAuthedBytes(
      `/jobs/${encodeURIComponent(jobId)}/results/${encodeURIComponent(imageId)}`
    );
    if (status === 401) {
      return NextResponse.json({ error: "Sign in required" }, { status: 401 });
    }
    if (status !== 200 || !bytes) {
      return NextResponse.json(
        { error: backendDetail(data, "Result not ready") },
        { status }
      );
    }
    const response = new NextResponse(bytes, {
      status: 200,
      headers: { "Content-Type": contentType, "Cache-Control": "private, no-store" },
    });
    applyTokenCookies(response, tokens);
    return response;
  }

  const { status, data, tokens } = await backendAuthed<JobView>(
    `/jobs/${encodeURIComponent(jobId)}`
  );
  if (status === 401) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  if (status !== 200) {
    return NextResponse.json(
      { error: backendDetail(data, "Failed to fetch job status") },
      { status }
    );
  }
  const response = NextResponse.json(data);
  applyTokenCookies(response, tokens);
  return response;
}
