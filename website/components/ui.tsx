import type { ReactNode } from "react";

/** Small shared building blocks so every page uses identical cards/badges. */

export function Card({
  title,
  children,
  className = "",
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white p-6 shadow-sm ${className}`}>
      {title ? <h2 className="mb-4 text-lg font-semibold text-slate-900">{title}</h2> : null}
      {children}
    </section>
  );
}

export type ConnectionState = "connected" | "disconnected" | "checking" | "unknown";

const STATE_STYLES: Record<ConnectionState, { dot: string; text: string; label: string }> = {
  connected: { dot: "bg-green-100 text-green-700", text: "text-green-700", label: "Connected" },
  disconnected: {
    dot: "bg-red-100 text-red-700",
    text: "text-red-700",
    label: "Disconnected",
  },
  checking: { dot: "bg-amber-100 text-amber-700", text: "text-amber-700", label: "Checking…" },
  unknown: { dot: "bg-slate-100 text-slate-600", text: "text-slate-600", label: "Not checked yet" },
};

export function ConnectionStatus({ state }: { state: ConnectionState }) {
  const style = STATE_STYLES[state];
  return (
    <p className={`flex items-center gap-3 ${style.text}`} role="status">
      <span
        aria-hidden="true"
        className={`flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold ${style.dot}`}
      >
        {state === "connected" ? "✓" : state === "disconnected" ? "✗" : "•"}
      </span>
      <span className="font-medium">{style.label}</span>
    </p>
  );
}

export function SkeletonCard({ lines = 3 }: { lines?: number }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm" aria-hidden="true">
      <div className="mb-4 h-5 w-32 animate-pulse rounded bg-slate-200" />
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="mb-3 h-4 animate-pulse rounded bg-slate-100" />
      ))}
    </div>
  );
}

export function PageShell({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
  );
}

export function Feedback({
  error,
  success,
}: {
  error?: string | null;
  success?: string | null;
}) {
  return (
    <>
      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}
      {success ? (
        <p
          role="status"
          className="mb-4 rounded-lg border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-800"
        >
          {success}
        </p>
      ) : null}
    </>
  );
}
