"use client";

import { useEffect } from "react";
import { PageShell } from "@/components/ui";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <PageShell>
      <div className="mx-auto max-w-md rounded-xl border border-red-200 bg-white p-6 text-center shadow-sm">
        <h1 className="mb-2 text-xl font-semibold text-slate-900">Something went wrong</h1>
        <p className="mb-4 text-sm text-slate-600">
          The page could not be displayed. Your account data has not been changed.
        </p>
        <button
          type="button"
          onClick={reset}
          className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition-colors hover:bg-blue-700"
        >
          Try again
        </button>
      </div>
    </PageShell>
  );
}
