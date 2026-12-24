import { backendErrorDetail, backendFetchJson } from './backend-fetch';
import type { KomaUser } from '~/types/user';

/**
 * Authentication against the local FastAPI backend (email/password).
 * Access tokens are short-lived; the stored refresh token rotates on use.
 * The same account works on the Next.js website.
 */
export type AuthProvider = 'dev-backend';

export interface AuthState {
  user: KomaUser | null;
  provider: AuthProvider;
  loading: boolean;
}

const DEV_SESSION_KEY = 'koma:dev-session';
interface DevSession {
  token: string;
  /** Long-lived rotating refresh token. */
  refreshToken?: string;
  user: KomaUser;
}

// Simple in-memory cache for /me endpoint to avoid redundant auth checks.
interface MeCache {
  data: { user: { id: string; email: string }; credits: number };
  timestamp: number;
}

/** Default TTL: 5 minutes (credentials are short-lived anyway). */
const ME_CACHE_TTL_MS = 5 * 60 * 1000;

class AuthService {
  provider: AuthProvider = 'dev-backend';
  private devSession: DevSession | null = null;
  private meCache: MeCache | null = null;

  async init(onChange: (s: AuthState) => void) {
    try {
      const stored = await chrome.storage.local.get(DEV_SESSION_KEY);
      this.devSession = (stored?.[DEV_SESSION_KEY] as DevSession | undefined) ?? null;
    } catch { this.devSession = null; }
    onChange(this.state());
  }

  private state(): AuthState {
    return { provider: 'dev-backend', loading: false, user: this.devSession?.user ?? null };
  }

  async getAccessToken(): Promise<string | null> {
    // Re-read storage: the popup may have signed in after this context loaded.
    try {
      const stored = await chrome.storage.local.get(DEV_SESSION_KEY);
      this.devSession = (stored?.[DEV_SESSION_KEY] as DevSession | undefined) ?? this.devSession;
    } catch { /* keep cached */ }
    return this.devSession?.token ?? null;
  }

  async getMe(): Promise<{ user: { id: string; email: string }; credits: number }> {
    const now = Date.now();
    // Return cached data if still fresh.
    if (this.meCache && now - this.meCache.timestamp < ME_CACHE_TTL_MS) {
      return this.meCache.data;
    }
    // Fetch /me directly: translationApi.me() would be a circular import
    // (translation-api already imports this service for the access token).
    const token = await this.getAccessToken();
    const { status, data } = await backendFetchJson('/me', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (status < 200 || status >= 300) throw new Error(backendErrorDetail(data, status));
    const me = data as { user: { id: string; email: string }; credits: number };
    this.meCache = { data: me, timestamp: now };
    return me;
  }

  /**
   * Observe session changes from the popup (same extension storage) so the
   * in-page panel reflects sign-in/out without a reload.
   */
  observeExternalChanges(onChange: (s: AuthState) => void) {
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !(DEV_SESSION_KEY in changes)) return;
      this.devSession = (changes[DEV_SESSION_KEY].newValue as DevSession | undefined) ?? null;
      onChange(this.state());
    });
  }

  async signIn(email: string, password: string): Promise<void> {
    const { status, data } = await backendFetchJson('/auth/login', {
      method: 'POST', jsonBody: { email, password },
    });
    if (status < 200 || status >= 300) throw new Error(backendErrorDetail(data, status));
    const body = data as { access_token: string; refresh_token?: string; user: KomaUser };
    this.devSession = { token: body.access_token, refreshToken: body.refresh_token, user: body.user };
    await chrome.storage.local.set({ [DEV_SESSION_KEY]: this.devSession });
  }

  async signUp(email: string, password: string): Promise<void> {
    const { status, data } = await backendFetchJson('/auth/register', {
      method: 'POST', jsonBody: { email, password },
    });
    if (status < 200 || status >= 300) throw new Error(backendErrorDetail(data, status));
    const body = data as { access_token: string; refresh_token?: string; user: KomaUser };
    this.devSession = { token: body.access_token, refreshToken: body.refresh_token, user: body.user };
    await chrome.storage.local.set({ [DEV_SESSION_KEY]: this.devSession });
  }

  /**
   * Exchange the stored refresh token for a new access+refresh pair
   * (rotation: the presented refresh token is revoked server-side).
   * Returns false when there is no refreshable session.
   */
  async refreshSession(): Promise<boolean> {
    if (!this.devSession?.refreshToken) return false;
    try {
      const { status, data } = await backendFetchJson('/auth/refresh', {
        method: 'POST', jsonBody: { refresh_token: this.devSession.refreshToken },
      });
      if (status < 200 || status >= 300) return false;
      const body = data as { access_token: string; refresh_token?: string; user?: KomaUser };
      this.devSession = {
        token: body.access_token,
        refreshToken: body.refresh_token ?? this.devSession.refreshToken,
        user: body.user ?? this.devSession.user,
      };
      await chrome.storage.local.set({ [DEV_SESSION_KEY]: this.devSession });
      return true;
    } catch {
      return false;
    }
  }

  async signOut(): Promise<void> {
    // Best-effort server-side revocation before discarding the session.
    if (this.devSession?.refreshToken) {
      try {
        await backendFetchJson('/auth/logout', {
          method: 'POST', jsonBody: { refresh_token: this.devSession.refreshToken },
        });
      } catch { /* offline sign-out still clears local state */ }
    }
    this.devSession = null;
    this.meCache = null;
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
