import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getDodoClient } from "@/lib/dodo";
import { isSupabaseConfigured } from "@/lib/supabase/env";

/**
 * POST /api/account/delete
 * Server-side account deletion:
 * 1. Best-effort: schedule cancellation of the active Dodo subscription at
 *    the next billing date (so the user is not charged again).
 * 2. Deletes the Supabase auth user via the service role — the
 *    profiles/user_credits/subscriptions rows cascade-delete (see migration).
 * Requires SUPABASE_SERVICE_ROLE_KEY server-side; without it we refuse
 * rather than half-deleting.
 */
export async function POST() {
  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Accounts are not configured on this site yet." }, { status: 503 });
  }
  const supabase = await createClient();
  const { data: userData } = await supabase!.auth.getUser();
  const user = userData.user;
  if (!user) {
    return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
  }

  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Account deletion is not configured yet (missing service-role key). Please contact support." },
      { status: 503 }
    );
  }

  // Best-effort Dodo cancellation — never block deletion on it, but do try.
  try {
    const dodo = getDodoClient();
    if (dodo.configured) {
      const { data: sub } = await admin
        .from("subscriptions")
        .select("dodo_subscription_id, status")
        .eq("user_id", user.id)
        .in("status", ["active", "past_due", "on_hold", "paused"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      const subId = sub?.dodo_subscription_id as string | undefined;
      if (subId) {
        await dodo.client.subscriptions.update(subId, {
          status: "cancelled",
          cancel_at_next_billing_date: true,
          cancel_reason: "cancelled_by_customer",
        });
      }
    }
  } catch (error) {
    console.warn("[account-delete] Dodo cancellation failed (best-effort):", error);
  }

  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) {
    return NextResponse.json(
      { error: "Could not delete your account. Please contact support." },
      { status: 500 }
    );
  }
  return NextResponse.json({ deleted: true });
}
