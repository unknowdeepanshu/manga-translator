import type { ReactNode } from "react";
import Link from "next/link";

export interface TocItem {
  id: string;
  label: string;
}

/**
 * Shared shell for /terms and /privacy.
 * - Visible last-updated date (Cache-Components-safe: passed as a constant
 *   string from the page, never computed from the clock at render).
 * - Back-to-home + cross-links between the two legal documents.
 * - Compact table of contents with anchor navigation.
 * No animations on legal pages.
 */
export function LegalPage({
  title,
  intro,
  lastUpdated,
  current,
  toc,
  children,
}: {
  title: string;
  intro: string;
  lastUpdated: string;
  current: "privacy" | "terms";
  toc: TocItem[];
  children: ReactNode;
}) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
      <nav aria-label="Legal pages" className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <Link href="/" className="text-koma-muted transition-colors hover:text-koma-ink">
          ← Back to home
        </Link>
        <Link
          href="/privacy"
          aria-current={current === "privacy" ? "page" : undefined}
          className={
            current === "privacy"
              ? "font-medium text-koma-accent"
              : "text-koma-muted transition-colors hover:text-koma-ink"
          }
        >
          Privacy Policy
        </Link>
        <Link
          href="/terms"
          aria-current={current === "terms" ? "page" : undefined}
          className={
            current === "terms"
              ? "font-medium text-koma-accent"
              : "text-koma-muted transition-colors hover:text-koma-ink"
          }
        >
          Terms of Service
        </Link>
      </nav>

      <h1 className="mt-8 text-3xl font-bold tracking-tight text-koma-ink sm:text-4xl">{title}</h1>
      <p className="mt-3 text-sm text-koma-muted">
        Last updated: <time dateTime="2026-12-23">{lastUpdated}</time>
      </p>
      <p className="mt-4 leading-relaxed text-koma-muted">{intro}</p>

      <nav
        aria-label="Table of contents"
        className="mt-8 rounded-2xl border border-koma-border bg-koma-panel p-5"
      >
        <h2 className="text-sm font-semibold uppercase tracking-wide text-koma-muted">Contents</h2>
        <ol className="mt-3 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
          {toc.map((item, i) => (
            <li key={item.id}>
              <a
                href={`#${item.id}`}
                className="text-koma-muted transition-colors hover:text-koma-accent"
              >
                {i + 1}. {item.label}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className="mt-10 space-y-9 text-[15px] leading-relaxed text-koma-muted [&_h2]:scroll-mt-24 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-koma-ink [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-1.5 [&_strong]:font-medium [&_strong]:text-koma-ink">
        {children}
      </div>

      <div className="mt-14 border-t border-koma-border pt-6 text-sm">
        <p className="text-koma-muted">
          {current === "privacy" ? (
            <>
              Also see our{" "}
              <Link href="/terms" className="text-koma-accent hover:underline">
                Terms of Service
              </Link>
              .
            </>
          ) : (
            <>
              Also see our{" "}
              <Link href="/privacy" className="text-koma-accent hover:underline">
                Privacy Policy
              </Link>
              .
            </>
          )}{" "}
          <Link href="/" className="text-koma-accent hover:underline">
            Back to home
          </Link>
        </p>
      </div>
    </main>
  );
}

export function LegalSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-3 scroll-mt-24">
        {title}
      </h2>
      {children}
    </section>
  );
}
