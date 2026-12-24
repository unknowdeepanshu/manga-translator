"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/env";

function GoogleIcon() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5a5.6 5.6 0 0 1-2.4 3.7v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.9-3a6.9 6.9 0 0 1-10-3.7H2.1v3.1A12 12 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M6 14.4a7.2 7.2 0 0 1 0-4.8V6.5H2.1a12 12 0 0 0 0 11l3.9-3.1z"
      />
      <path
        fill="#EA4335"
        d="M12 5.4c1.8 0 3 .8 3.7 1.4l2.7-2.6A11.9 11.9 0 0 0 12 0 12 12 0 0 0 2.1 6.5l3.9 3A6.9 6.9 0 0 1 12 5.4z"
      />
    </svg>
  );
}

/**
 * Google-only sign-in (Supabase OAuth). `next` is a same-site path the user
 * returns to after the OAuth callback — e.g. the checkout continuation when
 * they clicked a pricing plan while signed out.
 */
export function GoogleSignInButton({ next = "/account" }: { next?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    const supabase = createClient();
    if (!supabase) {
      setError(
        "Google sign-in is not configured on this site yet. Please check back soon or contact support."
      );
      return;
    }
    setBusy(true);
    setError(null);
    const callback = new URL("/auth/callback", window.location.origin);
    callback.searchParams.set("next", next);
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: callback.toString() },
    });
    if (oauthError) {
      setError(oauthError.message);
      setBusy(false);
    }
    // On success the browser navigates to Google — nothing else to do.
  }

  if (!isSupabaseConfigured()) {
    return (
      <p role="status" className="rounded-lg border border-koma-border bg-koma-panel px-4 py-3 text-sm text-koma-muted">
        Google sign-in is not configured yet. Set the Supabase environment variables (see
        <code className="mx-1 rounded bg-koma-sand px-1.5 py-0.5 text-xs text-koma-ink">.env.example</code>
        ) to enable it.
      </p>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        className="flex w-full items-center justify-center gap-3 rounded-lg bg-white px-5 py-3 text-sm font-semibold text-zinc-800 shadow-sm transition-all hover:bg-zinc-100 disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <GoogleIcon />}
        {busy ? "Redirecting to Google…" : "Continue with Google"}
      </button>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-red-300">
          {error}
        </p>
      ) : null}
    </div>
  );
}
