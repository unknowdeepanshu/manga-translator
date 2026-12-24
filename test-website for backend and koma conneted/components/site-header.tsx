import Link from "next/link";

/**
 * Shared site header (Server Component — no browser APIs, so its output is
 * identical on server and client). Replaces the copy-pasted <nav> blocks
 * that each page previously rendered with different colours.
 */
const NAV_LINKS = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/credits", label: "Credits" },
  { href: "/settings", label: "Settings" },
  { href: "/login", label: "Sign in" },
] as const;

export function SiteHeader() {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-2 font-semibold text-slate-900">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-md bg-blue-600 text-sm font-bold text-white"
          >
            K
          </span>
          Koma Manga Translator
        </Link>
        <nav aria-label="Primary">
          <ul className="flex flex-wrap items-center gap-1 text-sm">
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="rounded-md px-3 py-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </header>
  );
}
