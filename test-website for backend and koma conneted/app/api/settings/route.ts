import { NextResponse } from "next/server";
import { getSettings, saveSettings } from "@/lib/store";

export async function GET() {
  return NextResponse.json(getSettings());
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const { backendUrl } = body as { backendUrl?: string };

  if (backendUrl) {
    saveSettings(backendUrl);
    return NextResponse.json({
      success: true,
      message: "Backend URL saved",
      backendUrl: getSettings().backendUrl,
      lastUpdated: getSettings().lastUpdated,
    });
  }

  return NextResponse.json(
    {
      error:
        "Only the backend URL can be changed here. Credits and account data are managed by the backend (see Credits).",
    },
    { status: 405 }
  );
}
