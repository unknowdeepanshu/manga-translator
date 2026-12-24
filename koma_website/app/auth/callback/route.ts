import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/** Only same-site absolute paths may be used as the post-login destination. */
function safeNext(raw: string | null): string {
  if (raw && raw.startsWith("/") && !raw.startsWith("//")) return raw;
  return "/account";
}

/**
 * Google OAuth callback: exchanges the auth code for a session (cookies are
 * set by the server client), then redirects to `next` (default /account).
 * First-login profile/credit rows are created by the database trigger in
 * supabase/migrations/0001_initial.sql.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const next = safeNext(url.searchParams.get("next"));

  if (code) {
    const supabase = await createClient();
    if (supabase) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) {
        return NextResponse.redirect(new URL(next, url.origin));
      }
    }
  }

  return NextResponse.redirect(new URL("/login?error=auth_failed", url.origin));
}
