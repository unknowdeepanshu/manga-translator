const STORAGE_KEY = 'koma:api-url';
export const DEFAULT_API_BASE = 'http://127.0.0.1:8000/api/v1';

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
