"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Card, Feedback, PageShell } from "@/components/ui";
import { postJson } from "@/lib/client-api";

interface AuthResponse {
  success?: boolean;
  message?: string;
  user?: { id: string; email: string };
  credits?: number;
  error?: string;
  detail?: string;
}

export function LoginForm() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setPending(true);
    try {
      const { ok, data } = await postJson<AuthResponse>("/api/auth", {
        action: mode,
        email,
        password,
      });
      if (!ok || !data.success) {
        setError(data.error || data.detail || "Authentication failed");
        return;
      }
      // The API route stored the backend tokens in httpOnly cookies; the
      // same account works in the Chrome extension (sign in there with the
      // same email/password).
      setSuccess(data.message || (mode === "login" ? "Signed in" : "Account created"));
      router.push("/dashboard");
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setPending(false);
    }
  }

  const inputClass =
    "w-full rounded-lg border border-slate-300 px-3 py-2 focus:border-blue-500";

  return (
    <PageShell>
      <div className="mx-auto max-w-md">
        <Card title={mode === "login" ? "Sign in" : "Create account"}>
          <Feedback error={error} success={success} />
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="email" className="mb-1 block text-sm font-medium text-slate-700">
                Email
              </label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="password" className="mb-1 block text-sm font-medium text-slate-700">
                Password
              </label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                placeholder="••••••••"
                minLength={mode === "register" ? 8 : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className={inputClass}
              />
              {mode === "register" ? (
                <p className="mt-1 text-xs text-slate-400">At least 8 characters.</p>
              ) : null}
            </div>
            <button
              type="submit"
              disabled={pending}
              className="w-full rounded-lg bg-blue-600 py-2 font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {pending ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-slate-600">
            {mode === "login" ? (
              <>
                Don&apos;t have an account?{" "}
                <button
                  type="button"
                  onClick={() => {
                    setMode("register");
                    setError(null);
                    setSuccess(null);
                  }}
                  className="font-medium text-blue-600 underline hover:text-blue-700"
                >
                  Register
                </button>
              </>
            ) : (
              <>
                Already have an account?{" "}
                <button
                  type="button"
                  onClick={() => {
                    setMode("login");
                    setError(null);
                    setSuccess(null);
                  }}
                  className="font-medium text-blue-600 underline hover:text-blue-700"
                >
                  Sign in
                </button>
              </>
            )}
          </p>
          <p className="mt-3 text-center text-xs text-slate-400">
            One account for the website and the Chrome extension.
          </p>
        </Card>
      </div>
    </PageShell>
  );
}
