const STORAGE_KEY = 'koma:api-url';
export const DEFAULT_API_BASE = 'http://127.0.0.1:8001/api/v1';

export async function getApiBase(): Promise<string> {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    const override = stored?.[STORAGE_KEY];
    if (typeof override === 'string' && override.trim()) return override.trim().replace(/\/$/, '');
  } catch { /* storage unavailable (tests) */ }
  return (import.meta.env.VITE_KOMA_API_URL || DEFAULT_API_BASE).replace(/\/$/, '');
}

export async function setApiBase(url: string): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: url.trim().replace(/\/$/, '') });
}

/** Backend origin (scheme + host) derived from the configured API base. */
export function backendOrigin(apiBase: string): string {
  try {
    return new URL(apiBase).origin;
  } catch {
    // Tolerate values without a scheme, e.g. "127.0.0.1:8001/api/v1".
    return apiBase.replace(/\/api\/v1\/?$/, '').replace(/\/$/, '');
  }
}

/**
 * Resolve a backend artifact path.  The API base includes /api/v1 while
 * uploaded/cleaned files are served from the server root (/files/...).
 */
export async function resolveBackendUrl(path: string): Promise<string> {
  if (!path) return path;
  if (/^https?:\/\//i.test(path) || path.startsWith('data:') || path.startsWith('blob:')) {
    return path;
  }
  const origin = backendOrigin(await getApiBase());
  return `${origin}${path.startsWith('/') ? '' : '/'}${path}`;
}
