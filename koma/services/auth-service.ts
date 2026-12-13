import { createClient, type SupabaseClient, type Session } from '@supabase/supabase-js';
import { getApiBase } from './api-config';
import type { KomaUser } from '~/types/user';

/**
 * Authentication. Supabase is used when VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
 * are configured; otherwise the local FastAPI backend's dev-auth endpoints are
 * used (see backend/API.md) so the project runs end-to-end locally.
 * Only the anon key is used here — never a service-role key.
 */
export type AuthProvider = 'supabase' | 'dev-backend';

export interface AuthState {
  user: KomaUser | null;
  provider: AuthProvider;
  loading: boolean;
}

const DEV_SESSION_KEY = 'koma:dev-session';
interface DevSession { token: string; user: KomaUser }

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

class AuthService {
  provider: AuthProvider = supabaseConfigured ? 'supabase' : 'dev-backend';
  private supabase: SupabaseClient | null = null;
  private devSession: DevSession | null = null;
  private session: Session | null = null;

  private client(): SupabaseClient | null {
    if (!supabaseConfigured) return null;
    if (!this.supabase) {
      this.supabase = createClient(supabaseUrl!, supabaseAnonKey!, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          storage: {
            getItem: async (k) => (await chrome.storage.local.get(k))[k] as string | undefined ?? null,
            setItem: async (k, v) => { await chrome.storage.local.set({ [k]: v }); },
            removeItem: async (k) => { await chrome.storage.local.remove(k); },
          },
        },
      });
    }
    return this.supabase;
  }

  async init(onChange: (s: AuthState) => void) {
    if (this.provider === 'supabase') {
      const sb = this.client()!;
      const { data } = await sb.auth.getSession();
      this.session = data.session;
      sb.auth.onAuthStateChange((_e, s) => {
        this.session = s;
        onChange(this.state());
      });
    } else {
      try {
        const stored = await chrome.storage.local.get(DEV_SESSION_KEY);
        this.devSession = (stored?.[DEV_SESSION_KEY] as DevSession | undefined) ?? null;
      } catch { this.devSession = null; }
    }
    onChange(this.state());
  }

  private state(): AuthState {
    if (this.provider === 'supabase') {
      const u = this.session?.user;
      return { provider: 'supabase', loading: false, user: u ? { id: u.id, email: u.email ?? '' } : null };
    }
    return { provider: 'dev-backend', loading: false, user: this.devSession?.user ?? null };
  }

  async getAccessToken(): Promise<string | null> {
    if (this.provider === 'supabase') {
      const sb = this.client();
      if (!sb) return null;
      const { data } = await sb.auth.getSession();
      return data.session?.access_token ?? null;
    }
    // Re-read storage: the popup may have signed in after this context loaded.
    try {
      const stored = await chrome.storage.local.get(DEV_SESSION_KEY);
      this.devSession = (stored?.[DEV_SESSION_KEY] as DevSession | undefined) ?? this.devSession;
    } catch { /* keep cached */ }
    return this.devSession?.token ?? null;
  }

  /**
   * In dev-auth mode, observe session changes from the popup (same extension
   * storage) so the in-page panel reflects sign-in/out without a reload.
   */
  observeExternalChanges(onChange: (s: AuthState) => void) {
    if (this.provider !== 'dev-backend' || typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !(DEV_SESSION_KEY in changes)) return;
      this.devSession = (changes[DEV_SESSION_KEY].newValue as DevSession | undefined) ?? null;
      onChange(this.state());
    });
  }

  async signIn(email: string, password: string): Promise<void> {
    if (this.provider === 'supabase') {
      const { error } = await this.client()!.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
      return;
    }
    const res = await fetch(`${await getApiBase()}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) throw new Error(await errorText(res));
    const data = await res.json() as DevSession & { access_token: string };
    this.devSession = { token: data.access_token, user: data.user };
    await chrome.storage.local.set({ [DEV_SESSION_KEY]: this.devSession });
  }

  async signUp(email: string, password: string): Promise<void> {
    if (this.provider === 'supabase') {
      const { error } = await this.client()!.auth.signUp({ email, password });
      if (error) throw new Error(error.message);
      return;
    }
    const res = await fetch(`${await getApiBase()}/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) throw new Error(await errorText(res));
    const data = await res.json() as { access_token: string; user: KomaUser };
    this.devSession = { token: data.access_token, user: data.user };
    await chrome.storage.local.set({ [DEV_SESSION_KEY]: this.devSession });
  }

  async signOut(): Promise<void> {
    if (this.provider === 'supabase') {
      await this.client()!.auth.signOut();
      this.session = null;
      return;
    }
    this.devSession = null;
    await chrome.storage.local.remove(DEV_SESSION_KEY);
  }
}

export async function errorText(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === 'string') return data.detail;
    if (Array.isArray(data?.detail)) return data.detail.map((d: { msg?: string }) => d.msg ?? 'Invalid request').join('; ');
    return `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

export const authService = new AuthService();
