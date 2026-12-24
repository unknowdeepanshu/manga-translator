import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CalendarClock, Coins, Mail, User } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { getPlan } from "@/lib/plans";
import { AccountActions } from "@/components/account-actions";

export const metadata: Metadata = {
  title: "Your account",
  description: "Your Koma profile, subscription, and translation credit balance.",
};

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string | string[] }>;
}) {
  const { checkout } = await searchParams;
  const justReturnedFromCheckout = checkout === "return";
  const checkoutUnavailable = Boolean(checkout) && !justReturnedFromCheckout;

  if (!isSupabaseConfigured()) {
    return (
      <main className="mx-auto w-full max-w-2xl px-4 py-16 sm:px-6 sm:py-24">
        <h1 className="text-3xl font-bold tracking-tight text-koma-ink">Your account</h1>
        <p role="status" className="mt-4 rounded-xl border border-koma-border bg-koma-panel px-5 py-4 text-sm leading-relaxed text-koma-muted">
          Accounts are not available yet because Supabase is not configured for this site.
          Set <code className="rounded bg-koma-sand px-1.5 py-0.5 text-koma-ink">NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
          <code className="rounded bg-koma-sand px-1.5 py-0.5 text-koma-ink">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>{" "}
          (see <code className="rounded bg-koma-sand px-1.5 py-0.5 text-koma-ink">.env.example</code>), then
          sign in with Google.
        </p>
        <Link href="/#pricing" className="mt-6 inline-block rounded-lg bg-koma-accent px-5 py-2.5 text-sm font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white">
          See plans
        </Link>
      </main>
    );
  }

  const supabase = await createClient();
  const { data: userData } = await supabase!.auth.getUser();
  const user = userData.user;
  if (!user) {
    redirect("/login?next=%2Faccount");
  }

  const [{ data: profile }, { data: creditsRow }, { data: subscription }] = await Promise.all([
    supabase!.from("profiles").select("email, full_name, avatar_url").eq("id", user.id).maybeSingle(),
    supabase!.from("user_credits").select("available_credits").eq("user_id", user.id).maybeSingle(),
    supabase!
      .from("subscriptions")
      .select("plan_id, status, current_period_end")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const fullName =
    profile?.full_name ||
    (typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name : null) ||
    user.email ||
    "Koma user";
  const email = profile?.email || user.email || "—";
  const avatarUrl =
    profile?.avatar_url ||
    (typeof user.user_metadata?.avatar_url === "string" ? user.user_metadata.avatar_url : null);
  const availableCredits = creditsRow?.available_credits ?? 0;
  const plan = subscription?.plan_id ? getPlan(subscription.plan_id) : undefined;
  const planLabel = plan
    ? `${plan.name} plan`
    : subscription?.plan_id
      ? subscription.plan_id
      : "No active subscription";

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
      <h1 className="text-3xl font-bold tracking-tight text-koma-ink">Your account</h1>

      {checkoutUnavailable ? (
        <p role="status" className="mt-5 rounded-xl border border-koma-border bg-koma-panel px-5 py-4 text-sm leading-relaxed text-koma-muted">
          Checkout could not be started — it may not be configured yet, or your plan selection
          was invalid. You have not been charged. Please try again from the pricing section or
          contact support.
        </p>
      ) : null}

      {justReturnedFromCheckout ? (
        <p role="status" className="mt-5 rounded-xl border border-koma-accent/40 bg-koma-accent/10 px-5 py-4 text-sm leading-relaxed text-koma-ink">
          Thanks for your purchase. Credits appear here as soon as Dodo Payments confirms your
          payment — this can take a few seconds. If they don’t show up after a minute, refresh
          this page or contact support.
        </p>
      ) : null}

      {/* Profile */}
      <section aria-labelledby="account-profile" className="mt-8 rounded-2xl border border-koma-border bg-koma-panel p-6">
        <h2 id="account-profile" className="text-sm font-semibold uppercase tracking-wide text-koma-muted">
          Profile
        </h2>
        <div className="mt-4 flex flex-wrap items-center gap-4">
          {avatarUrl ? (
            <Image
              src={avatarUrl}
              alt=""
              width={56}
              height={56}
              className="h-14 w-14 rounded-full object-cover"
              unoptimized
            />
          ) : (
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-koma-sand text-koma-accent">
              <User className="h-6 w-6" aria-hidden="true" />
            </span>
          )}
          <div>
            <p className="text-base font-semibold text-koma-ink">{fullName}</p>
            <p className="mt-0.5 flex items-center gap-1.5 text-sm text-koma-muted">
              <Mail className="h-3.5 w-3.5" aria-hidden="true" />
              {email}
            </p>
          </div>
        </div>
      </section>

      {/* Credits & subscription */}
      <section aria-labelledby="account-credits" className="mt-5 grid gap-5 sm:grid-cols-2">
        <div className="rounded-2xl border border-koma-border bg-koma-panel p-6">
          <h2 id="account-credits" className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-koma-muted">
            <Coins className="h-4 w-4 text-koma-accent" aria-hidden="true" />
            Translation credits
          </h2>
          <p className="mt-3 text-4xl font-bold tracking-tight text-koma-ink">{availableCredits}</p>
          <p className="mt-1.5 text-sm text-koma-muted">
            available · 1 credit per translated image
          </p>
        </div>

        <div className="rounded-2xl border border-koma-border bg-koma-panel p-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-koma-muted">Subscription</h2>
          <p className="mt-3 text-lg font-semibold text-koma-ink">{planLabel}</p>
          <p className="mt-1.5 text-sm capitalize text-koma-muted">
            Status: {subscription?.status ?? "none"}
          </p>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-koma-muted">
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
            {subscription?.current_period_end
              ? `Renews / ends ${formatDate(subscription.current_period_end)}`
              : "No upcoming renewal date"}
          </p>
        </div>
      </section>

      {/* Actions */}
      <section aria-labelledby="account-actions" className="mt-8">
        <h2 id="account-actions" className="sr-only">
          Account actions
        </h2>
        <AccountActions />
      </section>
    </main>
  );
}
