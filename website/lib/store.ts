/**
 * Website settings that are not user data (currently only the backend base
 * URL). User accounts, credits and jobs live exclusively in the FastAPI
 * backend — this module must never hold per-user state again (that fake
 * in-memory user store is what this page used before integration).
 *
 * The URL defaults to BACKEND_API_URL (server-side env) or the local dev
 * backend, and can be overridden from the Settings page for this server
 * process. In production, set BACKEND_API_URL instead.
 */

interface SettingsShape {
  backendUrl: string | null;
  lastUpdated: string;
}

const globalForStore = globalThis as typeof globalThis & { __komaSettings?: SettingsShape };

function settingsStore(): SettingsShape {
  return (globalForStore.__komaSettings ??= {
    backendUrl: null,
    lastUpdated: new Date().toISOString(),
  });
}

export function getSettings(): { backendUrl: string; lastUpdated: string } {
  const stored = settingsStore();
  return {
    backendUrl: stored.backendUrl ?? process.env.BACKEND_API_URL ?? "http://127.0.0.1:8001/api/v1",
    lastUpdated: stored.lastUpdated,
  };
}

export function saveSettings(backendUrl: string): void {
  const stored = settingsStore();
  stored.backendUrl = backendUrl.replace(/\/$/, "");
  stored.lastUpdated = new Date().toISOString();
}
