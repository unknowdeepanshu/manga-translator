import { NextResponse } from "next/server";
import { getDodoClient, isDodoConfiguredForPlan } from "@/lib/dodo";
import { isServiceRoleConfigured, isSupabaseConfigured } from "@/lib/supabase/env";
import { PLANS } from "@/lib/plans";

/**
 * GET /api/health — configuration status only (no secrets, no user data).
 * Useful for verifying deployment env vars without exposing values.
 */
export async function GET() {
  const dodo = getDodoClient();
  return NextResponse.json({
    ok: true,
    supabase: isSupabaseConfigured(),
    serviceRole: isServiceRoleConfigured(),
    dodo: dodo.configured,
    plans: PLANS.map((plan) => ({
      id: plan.id,
      checkoutConfigured: Boolean(dodo.configured && isDodoConfiguredForPlan(plan.id)),
    })),
  });
}
