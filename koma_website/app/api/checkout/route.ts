import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { getPlan } from "@/lib/plans";
import { createCheckoutSession } from "@/lib/dodo";

/**
 * POST /api/checkout { planId }
 * - 401 { loginUrl } when signed out (Google login, then checkout continues
 *   via GET /api/checkout/continue).
 * - 200 { checkoutUrl } when signed in (Dodo hosted checkout).
 * - 503 when Supabase/Dodo is not configured yet — said honestly.
 * Credits are granted only by the Dodo webhook, never here.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { planId?: unknown } | null;
  const planId = typeof body?.planId === "string" ? body.planId : "";
  const plan = getPlan(planId);
  if (!plan) {
    return NextResponse.json({ error: "Unknown plan." }, { status: 400 });
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      {
        error:
          "Checkout is not available yet because sign-in is not configured on this site. Please check back soon or contact support.",
      },
      { status: 503 }
    );
  }

  const supabase = await createClient();
  const { data: userData } = await supabase!.auth.getUser();
  const user = userData.user;

  if (!user || !user.email) {
    const cont = `/api/checkout/continue?plan=${encodeURIComponent(plan.id)}`;
    return NextResponse.json(
      { loginUrl: `/login?next=${encodeURIComponent(cont)}` },
      { status: 401 }
    );
  }

  const origin = new URL(request.url).origin;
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
    origin,
  });

  if (result.ok) {
    return NextResponse.json({ checkoutUrl: result.checkoutUrl });
  }
  if (result.reason === "not_configured") {
    return NextResponse.json(
      {
        error: `Checkout is not configured yet (missing ${result.missing.join(", ")}). Please contact support.`,
      },
      { status: 503 }
    );
  }
  if (result.reason === "unknown_plan") {
    return NextResponse.json({ error: "Unknown plan." }, { status: 400 });
  }
  return NextResponse.json({ error: result.message }, { status: 502 });
}
