"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Loader2, LogOut, Settings2, Trash2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

/**
 * Account actions: buy/renew, manage subscription, sign out, delete account.
 * Deletion asks for confirmation inline, then calls the server route which
 * cancels billing (best-effort) and deletes the Supabase auth user.
 */
export function AccountActions() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  async function signOut() {
    setBusy("signout");
    const supabase = createClient();
    if (supabase) await supabase.auth.signOut();
    router.push("/");
    router.refresh();
  }

  async function manageSubscription() {
    setBusy("manage");
    setMessage(null);
    try {
      const res = await fetch("/api/billing/manage", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        url?: string;
        message?: string;
      };
      if (res.ok && data.url) {
        window.location.href = data.url;
        return;
      }
      setMessage(
        data.message ||
          "Subscription management is not available right now. Please contact support."
      );
    } catch {
      setMessage("Could not reach subscription management. Please try again.");
    }
    setBusy(null);
  }

  async function deleteAccount() {
    setBusy("delete");
    setMessage(null);
    try {
      const res = await fetch("/api/account/delete", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMessage(data.error || "Account deletion failed. Please contact support.");
        setBusy(null);
        return;
      }
      const supabase = createClient();
      if (supabase) await supabase.auth.signOut();
      router.push("/");
      router.refresh();
    } catch {
      setMessage("Could not delete your account. Please try again or contact support.");
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <Link
          href="/#pricing"
          className="inline-flex items-center gap-2 rounded-lg bg-koma-accent px-5 py-2.5 text-sm font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white"
        >
          Buy or renew a subscription
        </Link>
        <button
          type="button"
          onClick={manageSubscription}
          disabled={busy !== null}
          className="inline-flex items-center gap-2 rounded-lg bg-koma-sand px-5 py-2.5 text-sm font-semibold text-koma-ink transition-colors hover:bg-koma-border disabled:opacity-60"
        >
          {busy === "manage" ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Settings2 className="h-4 w-4" aria-hidden="true" />
          )}
          Manage subscription
        </button>
        <button
          type="button"
          onClick={signOut}
          disabled={busy !== null}
          className="inline-flex items-center gap-2 rounded-lg border border-koma-border bg-koma-panel px-5 py-2.5 text-sm font-semibold text-koma-ink transition-colors hover:bg-koma-sand-soft disabled:opacity-60"
        >
          {busy === "signout" ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <LogOut className="h-4 w-4" aria-hidden="true" />
          )}
          Sign out
        </button>
      </div>

      {message ? (
        <p role="status" className="text-sm text-koma-muted">
          {message}
        </p>
      ) : null}

      <div className="rounded-xl border border-koma-border bg-koma-panel p-5">
        <h3 className="text-sm font-semibold text-koma-ink">Delete account</h3>
        <p className="mt-1.5 text-sm leading-relaxed text-koma-muted">
          This permanently removes your Koma profile, credit balance, and subscription records.
          It does not automatically cancel billing with Dodo Payments — cancel your subscription
          first if you have an active one.
        </p>
        {confirmingDelete ? (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={deleteAccount}
              disabled={busy !== null}
              className="inline-flex items-center gap-2 rounded-lg bg-koma-danger px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {busy === "delete" ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              )}
              Yes, delete my account
            </button>
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              disabled={busy !== null}
              className="rounded-lg border border-koma-border px-4 py-2 text-sm font-medium text-koma-ink transition-colors hover:bg-koma-sand-soft disabled:opacity-60"
            >
              Keep my account
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            className="mt-4 inline-flex items-center gap-2 rounded-lg border border-koma-danger/50 px-4 py-2 text-sm font-medium text-red-300 transition-colors hover:bg-koma-danger/10"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Delete my account
          </button>
        )}
      </div>
    </div>
  );
}
