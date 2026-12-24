import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { isServiceRoleConfigured, supabaseServiceRoleKey, supabaseUrl } from "./env";

/**
 * SERVER-ONLY service-role client. Bypasses RLS — used exclusively for
 * sensitive operations that must not happen from the browser: Dodo webhook
 * credit grants, idempotent credit accounting, and account deletion.
 * Never import this from a Client Component.
 */
export function createAdminClient() {
  if (!isServiceRoleConfigured()) return null;
  return createSupabaseClient(supabaseUrl()!, supabaseServiceRoleKey()!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>;
