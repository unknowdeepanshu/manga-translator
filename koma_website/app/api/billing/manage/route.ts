import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

/**
 * POST /api/billing/manage
 * Redirects to the Dodo customer-management URL when one is configured via
 * DODO_CUSTOMER_PORTAL_URL. If Dodo has not issued a portal URL for this
 * account setup yet, we say so honestly instead of fabricating a link —
 * users can also cancel from the link in their Dodo receipt emails.
 */
export async function POST() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { message: "Sign-in is not configured yet, so subscription management is unavailable." },
      { status: 503 }
    );
  }
  const supabase = await createClient();
  const { data: userData } = await supabase!.auth.getUser();
  if (!userData.user) {
    return NextResponse.json({ message: "Please sign in first." }, { status: 401 });
  }

  const portalUrl = process.env.DODO_CUSTOMER_PORTAL_URL;
  if (portalUrl) {
    return NextResponse.json({ url: portalUrl });
  }
  return NextResponse.json(
    {
      message:
        "Online subscription management is not configured yet. You can cancel or update payment details from the link in your Dodo Payments receipt email, or contact support.",
    },
    { status: 503 }
  );
}
