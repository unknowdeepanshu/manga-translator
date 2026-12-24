"use client";

import { useState } from "react";
import { motion } from "motion/react";
import { Loader2 } from "lucide-react";
import type { Plan } from "@/lib/plans";

/**
 * Purchase funnel entry point:
 * logged out  -> server says 401 + loginUrl (Google sign-in, then checkout continues)
 * logged in   -> server creates a Dodo checkout session, we redirect to it
 * not set up  -> server says 503 and we show the honest message inline
 */
export function PurchaseButton({ plan, recommended }: { plan: Plan; recommended?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: plan.id }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        checkoutUrl?: string;
        loginUrl?: string;
        error?: string;
      };
      if (res.ok && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }
      if (res.status === 401 && data.loginUrl) {
        window.location.href = data.loginUrl;
        return;
      }
      setError(
        data.error ||
          "Checkout is not available right now. Please try again later or contact support."
      );
      setBusy(false);
    } catch {
      setError("Could not reach checkout. Please check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <div>
      <motion.button
        type="button"
        onClick={handleClick}
        disabled={busy}
        whileHover={{ scale: busy ? 1 : 1.02 }}
        whileTap={{ scale: busy ? 1 : 0.98 }}
        className={
          recommended
            ? "flex w-full items-center justify-center gap-2 rounded-lg bg-koma-accent px-5 py-3 text-sm font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white disabled:opacity-60"
            : "flex w-full items-center justify-center gap-2 rounded-lg bg-koma-sand px-5 py-3 text-sm font-semibold text-koma-ink transition-colors hover:bg-koma-border disabled:opacity-60"
        }
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
        {busy ? "Redirecting…" : `Get ${plan.name}`}
      </motion.button>
      {error ? (
        <p role="alert" className="mt-3 text-xs leading-relaxed text-red-300">
          {error}
        </p>
      ) : null}
    </div>
  );
}
