import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto w-full max-w-md px-4 py-24 text-center">
      <h1 className="text-2xl font-bold tracking-tight text-koma-ink">Page not found</h1>
      <p className="mt-3 text-sm text-koma-muted">The page you are looking for does not exist.</p>
      <Link
        href="/"
        className="mt-6 inline-block rounded-lg bg-koma-accent px-5 py-2.5 text-sm font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white"
      >
        Back to home
      </Link>
    </main>
  );
}
