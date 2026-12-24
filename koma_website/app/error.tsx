"use client";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto w-full max-w-md px-4 py-24 text-center">
      <h1 className="text-2xl font-bold tracking-tight text-koma-ink">Something went wrong</h1>
      <p className="mt-3 text-sm leading-relaxed text-koma-muted">
        An unexpected error occurred. Please try again — if the problem keeps happening, contact support.
      </p>
      <button
        type="button"
        onClick={reset}
        className="mt-6 rounded-lg bg-koma-accent px-5 py-2.5 text-sm font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white"
      >
        Try again
      </button>
    </main>
  );
}
