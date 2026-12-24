import { createBrowserClient } from "@supabase/ssr";
import { isSupabaseConfigured, supabaseAnonKey, supabaseUrl } from "./env";

/**
 * Browser Supabase client (anon key, RLS-protected). Returns null when
 * Supabase env vars are not configured yet so UI can show a setup notice
 * instead of crashing.
 */
export function createClient() {
  if (!isSupabaseConfigured()) return null;
  return createBrowserClient(supabaseUrl()!, supabaseAnonKey()!);
}
