/**
 * Supabase environment access. The site must still build and render (with a
 * clear "not configured" notice) before these variables are set, so nothing
 * here throws at import time.
 */

export function supabaseUrl(): string | undefined {
  return process.env.NEXT_PUBLIC_SUPABASE_URL || undefined;
}

export function supabaseAnonKey(): string | undefined {
  return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || undefined;
}

/** Server-only. Never expose to the browser. */
export function supabaseServiceRoleKey(): string | undefined {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || undefined;
}

export function isSupabaseConfigured(): boolean {
  return Boolean(supabaseUrl() && supabaseAnonKey());
}

export function isServiceRoleConfigured(): boolean {
  return Boolean(supabaseUrl() && supabaseServiceRoleKey());
}

/** Human-readable list of the missing variables, for setup notices. */
export function missingSupabaseEnv(): string[] {
  const missing: string[] = [];
  if (!supabaseUrl()) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!supabaseAnonKey()) missing.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  return missing;
}
