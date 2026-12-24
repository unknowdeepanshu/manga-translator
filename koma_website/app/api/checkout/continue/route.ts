import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { getPlan } from "@/lib/plans";
import { createCheckoutSession } from "@/lib/dodo";

/**
 * GET /api/checkout/continue?plan=<id>
 * Post-login continuation of the purchase funnel: after Google sign-in the
 * OAuth callback redirects here, we verify the session server-side, create
 * the Dodo checkout session, and redirect the browser to it.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const planId = url.searchParams.get("plan") ?? "";
  const plan = getPlan(planId);
  if (!plan) {
    return NextResponse.redirect(new URL("/#pricing", url.origin));
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.redirect(new URL("/account?checkout=unavailable", url.origin));
  }

  const supabase = await createClient();
  const { data: userData } = await supabase!.auth.getUser();
  const user = userData.user;
  if (!user || !user.email) {
    const cont = `/api/checkout/continue?plan=${encodeURIComponent(plan.id)}`;
    return NextResponse.redirect(
      new URL(`/login?next=${encodeURIComponent(cont)}`, url.origin)
    );
  }

  const result = await createCheckoutSession({
    planId: plan.id,
    user: {
      id: user.id,
      email: user.email,
      fullName:
        typeof user.user_metadata?.full_name === "string"
          ? user.user_metadata.full_name
          : null,
    },
    origin: url.origin,
  });

  if (result.ok) {
    return NextResponse.redirect(result.checkoutUrl);
  }
  return NextResponse.redirect(new URL("/account?checkout=unavailable", url.origin));
}
