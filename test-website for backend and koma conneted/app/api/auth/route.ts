import { NextResponse } from "next/server";
import {
  applyTokenCookies,
  backendAuthed,
  backendDetail,
  backendPublic,
  clearTokenCookies,
  readRefreshCookie,
  type TokenPair,
} from "@/lib/backend";

/**
 * Website auth proxy. Accounts live in the FastAPI backend; on success the
 * backend's access/refresh tokens are stored in httpOnly cookies (never in
 * localStorage), so the extension and website share one account system
 * without either side holding the other's credentials.
 */

interface BackendAuthResponse {
  access_token: string;
  refresh_token: string;
  user: { id: string; email: string };
  credits: number;
}

export async function GET() {
  return NextResponse.json({ message: "Auth endpoint ready", methods: ["POST"] });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const { action, email, password } = body as {
    action?: string;
    email?: string;
    password?: string;
  };

  if (action === "login" || action === "register") {
    if (!email || !password) {
      return NextResponse.json({ error: "Email and password required" }, { status: 400 });
    }
    const { status, data } = await backendPublic<BackendAuthResponse>(`/auth/${action}`, {
      method: "POST",
      body: { email, password },
    });
    if (status !== 200) {
      return NextResponse.json(
        { error: backendDetail(data, "Authentication failed") },
        { status }
      );
    }
    const response = NextResponse.json({
      success: true,
      message: action === "login" ? "Login successful" : "Account created successfully",
      user: data.user,
      credits: data.credits,
    });
    const tokens: TokenPair = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
    };
    applyTokenCookies(response, tokens);
    return response;
  }

  if (action === "check") {
    const { status, data, tokens } = await backendAuthed<{ user: { id: string; email: string }; credits: number }>(
      "/me"
    );
    if (status !== 200) {
      return NextResponse.json({ success: false, message: "No active session" });
    }
    const response = NextResponse.json({
      success: true,
      user: data.user,
      credits: data.credits,
    });
    applyTokenCookies(response, tokens);
    return response;
  }

  if (action === "logout") {
    const refreshToken = await readRefreshCookie();
    if (refreshToken) {
      await backendPublic("/auth/logout", { method: "POST", body: { refresh_token: refreshToken } });
    }
    const response = NextResponse.json({ success: true, message: "Logged out" });
    clearTokenCookies(response);
    return response;
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
