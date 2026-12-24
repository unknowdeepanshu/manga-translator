"use client";

import { useEffect, useState } from "react";
import { Card, ConnectionStatus, Feedback, PageShell } from "@/components/ui";
import type { ConnectionState } from "@/components/ui";
import { fetchCredits, fetchHealth, postJson } from "@/lib/client-api";

interface SettingsResponse {
  success?: boolean;
  message?: string;
  backendUrl?: string;
  balance?: number;
  error?: string;
}

export function SettingsClient() {
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:8001/api/v1");
  const [backendState, setBackendState] = useState<ConnectionState>("unknown");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | "topup" | null>(null);
  const [account, setAccount] = useState<{ email: string; credits: number } | null>(null);

  // Load the saved backend URL after mount (client-only effect; the initial
  // render keeps the default so server and client HTML match).
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/settings", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { backendUrl?: string } | null) => {
        if (data?.backendUrl) setBackendUrl(data.backendUrl);
      })
      .catch(() => {
        /* keep the default URL */
      });
    return () => controller.abort();
  }, []);

  async function testConnection() {
    setBusy("test");
    setError(null);
    setSuccess(null);
    setBackendState("checking");
    try {
      // Go through our own /api/health proxy (which probes the backend
      // server-side) instead of fetching 127.0.0.1:8001 directly from the
      // browser, where the request is subject to CORS and page-origin rules.
      const health = await fetchHealth();
      if (health.reachable) {
        setBackendState("connected");
        setSuccess(`Backend OK (${health.backend}, status: ${health.status}).`);
      } else {
        setBackendState("disconnected");
        setError(health.error || "Backend is not reachable.");
      }
    } catch {
      setBackendState("disconnected");
      setError("Cannot reach the backend. Is the Python server running?");
    } finally {
      setBusy(null);
    }
  }

  async function saveSettings() {
    setBusy("save");
    setError(null);
    setSuccess(null);
    try {
      const { ok, data } = await postJson<SettingsResponse>("/api/settings", { backendUrl });
      if (!ok || !data.success) {
        setError(data.error || "Error saving settings.");
        return;
      }
      if (data.backendUrl) setBackendUrl(data.backendUrl);
      setSuccess("Settings saved. Testing the new backend URL…");
      await testConnection();
    } catch {
      setError("Error saving settings.");
    } finally {
      setBusy(null);
    }
  }

  // Show the signed-in backend account (if any). Top-ups go through the
  // backend's local testing endpoint and are recorded in the ledger.
  useEffect(() => {
    const controller = new AbortController();
    fetchCredits(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) {
          setAccount({ email: data.user.email, credits: data.credits });
        }
      },
      () => undefined
    );
    return () => controller.abort();
  }, []);

  async function topUpCredits(amount: number) {
    setBusy("topup");
    setError(null);
    setSuccess(null);
    try {
      const { ok, data } = await postJson<SettingsResponse>("/api/credits", {
        action: "topup",
        amount,
      });
      if (!ok || !data.success) {
        setError(data.error || "Top-up failed.");
        return;
      }
      setSuccess(data.message || `Added ${amount} credits.`);
      if (account && data.balance !== undefined) {
        setAccount({ ...account, credits: data.balance });
      }
    } catch {
      setError("Connection error.");
    } finally {
      setBusy(null);
    }
  }

  const primaryButton =
    "w-full rounded-lg bg-blue-600 py-2 font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60";
  const secondaryButton =
    "w-full rounded-lg border border-slate-300 bg-white py-2 font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60";

  return (
    <PageShell>
      <div className="mx-auto max-w-2xl space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Settings</h1>
        <Feedback error={error} success={success} />

        <Card title="Backend configuration">
          <p className="mb-4 text-sm text-slate-500">
            Connection to the Python/FastAPI backend — the source of truth for accounts,
            credits and translation jobs. The website server uses this URL for all backend
            calls (health, sign-in, credits, history); the Chrome extension connects to the
            backend directly with its own setting.
          </p>
          <div className="space-y-4">
            <div>
              <label htmlFor="backendUrl" className="mb-1 block text-sm font-medium text-slate-700">
                API base URL
              </label>
              <input
                id="backendUrl"
                name="backendUrl"
                type="text"
                value={backendUrl}
                onChange={(e) => setBackendUrl(e.target.value)}
                placeholder="http://127.0.0.1:8001/api/v1"
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
              <p className="mt-1 text-xs text-slate-500">
                Use the default for local development, or specify a remote URL.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void testConnection()}
              disabled={busy !== null}
              className={primaryButton}
            >
              {busy === "test" ? "Testing…" : "Test connection"}
            </button>
            <button
              type="button"
              onClick={() => void saveSettings()}
              disabled={busy !== null}
              className="w-full rounded-lg bg-green-600 py-2 font-medium text-white transition-colors hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy === "save" ? "Saving…" : "Save settings"}
            </button>
          </div>
        </Card>

        <Card title="Backend connection">
          <ConnectionStatus state={backendState} />
          <p className="mt-2 text-sm text-slate-500">
            This reflects the Python backend only. The website cannot detect
            whether the Chrome extension is installed — the extension talks to
            the backend directly, so a connected backend here is necessary but
            not sufficient for translations to work.
          </p>
        </Card>

        <Card title="Account & credits">
          {account ? (
            <p className="mb-4 text-sm text-slate-600">
              Signed in as <span className="font-medium text-slate-900">{account.email}</span>{" "}
              · {account.credits} credits (managed by the backend; the same account works in
              the Chrome extension).
            </p>
          ) : (
            <p className="mb-4 text-sm text-slate-500">
              Not signed in, or the backend is unreachable. Credit balances are always read
              from the backend — they cannot be edited here.
            </p>
          )}
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => void topUpCredits(100)}
              disabled={busy !== null}
              className={
                "w-full rounded-lg bg-green-600 py-2 font-medium text-white transition-colors hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-60"
              }
            >
              {busy === "topup" ? "Adding…" : "Add 100 test credits"}
            </button>
            <button
              type="button"
              onClick={() => void topUpCredits(500)}
              disabled={busy !== null}
              className={secondaryButton}
            >
              Add 500 test credits
            </button>
          </div>
        </Card>
      </div>
    </PageShell>
  );
}
