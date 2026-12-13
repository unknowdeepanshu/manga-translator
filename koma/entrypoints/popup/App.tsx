import { useCallback, useEffect, useState } from 'react';
import { KomaLogo, KButton } from '~/components/ui';
import { authStore } from '~/stores/auth-store';
import { authService } from '~/services/auth-service';
import { creditService } from '~/services/credit-service';
import { translationApi } from '~/services/translation-api';
import { getApiBase, setApiBase } from '~/services/api-config';
import { popupStore } from '~/stores/popup-store';
import type { TranslationHistoryItem } from '~/types/translation';

export function App() {
  const { user, provider, loading } = authStore.useAuthState();
  const { enabled: popupEnabled, loaded: popupLoaded } = popupStore.usePopupState();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [history, setHistory] = useState<TranslationHistoryItem[]>([]);
  const [apiUrl, setApiUrl] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const loadAccount = useCallback(async () => {
    if (!user) { setBalance(null); setHistory([]); return; }
    try { setBalance(await creditService.getBalance()); } catch { setBalance(null); }
    try { setHistory(await translationApi.history()); } catch { setHistory([]); }
  }, [user]);

  useEffect(() => { void loadAccount(); }, [loadAccount]);
  useEffect(() => { void getApiBase().then(setApiUrl); }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null); setNotice(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const buyCredits = () => run(async () => {
    const url = await translationApi.createCheckout('credits-100');
    await chrome.tabs.create({ url });
  });

  return (
    <div className="koma-root w-[320px] bg-koma-bg p-3 text-koma-ink">
      <header className="mb-3 flex items-center gap-2">
        <KomaLogo size={22} />
        <div className="leading-tight">
          <div className="text-[15px] font-semibold">Koma</div>
          <div className="text-[11px] text-koma-muted">Manga translator</div>
        </div>
        {user && balance != null && (
          <span className="ml-auto rounded-full bg-koma-sand px-2 py-0.5 text-[12px] font-medium">{balance} credits</span>
        )}
      </header>

      <section className="mb-3 flex items-center justify-between gap-3 rounded-xl bg-koma-panel px-3 py-2 ring-1 ring-koma-border">
        <div className="min-w-0">
          <div className="text-[12px] font-semibold">Floating popup</div>
          <div className="text-[10px] text-koma-muted">
            {!popupLoaded ? 'Loading…' : popupEnabled ? 'Shown on every website' : 'Hidden on every website'}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={popupEnabled}
          aria-label="Floating popup"
          title="Show or hide the floating Koma popup"
          disabled={!popupLoaded}
          onClick={() => popupStore.setEnabled(!popupEnabled)}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${popupEnabled ? 'bg-koma-accent' : 'bg-koma-sand'
            }`}
        >
          <span
            aria-hidden="true"
            className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${popupEnabled ? 'translate-x-5.5' : 'translate-x-0.5'
              }`}
          />
        </button>
      </section>

      {loading ? (
        <p className="text-[12px] text-koma-muted">Loading account…</p>
      ) : user ? (
        <section className="space-y-2">
          <div className="flex items-center justify-between rounded-xl bg-koma-panel px-3 py-2 ring-1 ring-koma-border">
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium">{user.email}</div>
              <div className="text-[11px] text-koma-muted">{provider === 'supabase' ? 'Supabase account' : 'Local backend account'}</div>
            </div>
            <KButton variant="ghost" disabled={busy} onClick={() => void run(async () => { await authService.signOut(); })}>Sign out</KButton>
          </div>
          <KButton variant="secondary" className="w-full" disabled={busy} onClick={buyCredits}>Buy credits</KButton>
          {error && <p className="text-[12px] text-koma-danger">{error}</p>}
          {notice && <p className="text-[12px] text-koma-muted">{notice}</p>}

          <h2 className="pt-1 text-[12px] font-semibold">Recent translations</h2>
          {history.length === 0 ? (
            <p className="text-[12px] text-koma-muted">No translations yet. Open a manga page and use the Koma button.</p>
          ) : (
            <ul className="max-h-44 space-y-1 overflow-y-auto pr-1">
              {history.map((h) => (
                <li key={h.jobId} className="flex items-center justify-between rounded-lg bg-koma-panel px-2.5 py-1.5 text-[12px] ring-1 ring-koma-border">
                  <span>{new Date(h.createdAt).toLocaleString()}</span>
                  <span className="text-koma-muted">{h.imageCount} img · {h.targetLang} · {h.status}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => { e.preventDefault(); void run(async () => { await authService.signIn(email, password); }); }}
        >
          <label className="block text-[12px] text-koma-muted">
            Email
            <input value={email} onChange={(e) => setEmail(e.target.value)} required type="email" autoComplete="username"
              className="mt-1 w-full rounded-lg border border-koma-border bg-white px-2.5 py-1.5 text-[13px] text-koma-ink outline-none focus:border-koma-accent" />
          </label>
          <label className="block text-[12px] text-koma-muted">
            Password
            <input value={password} onChange={(e) => setPassword(e.target.value)} required type="password" autoComplete="current-password"
              className="mt-1 w-full rounded-lg border border-koma-border bg-white px-2.5 py-1.5 text-[13px] text-koma-ink outline-none focus:border-koma-accent" />
          </label>
          {error && <p className="text-[12px] text-koma-danger">{error}</p>}
          <div className="flex gap-2">
            <KButton type="submit" variant="primary" className="flex-1" disabled={busy}>Sign in</KButton>
            <KButton type="button" variant="secondary" className="flex-1" disabled={busy}
              onClick={() => void run(async () => { await authService.signUp(email, password); })}>
              Create account
            </KButton>
          </div>
          <p className="text-[11px] text-koma-muted">
            {provider === 'supabase'
              ? 'Account via Supabase.'
              : 'Using the local Python backend for accounts (configure Supabase env vars for production).'}
          </p>
        </form>
      )}

      <div className="mt-3 border-t border-koma-border pt-2">
        <label className="block text-[11px] text-koma-muted">
          Backend URL
          <span className="mt-1 flex gap-1">
            <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-koma-border bg-white px-2 py-1 text-[12px] text-koma-ink outline-none focus:border-koma-accent" />
            <KButton variant="secondary" disabled={busy} onClick={() => void run(async () => { await setApiBase(apiUrl); setNotice('Backend URL saved.'); })}>
              Save
            </KButton>
          </span>
        </label>
      </div>
    </div>
  );
}
