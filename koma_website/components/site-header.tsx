"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { LogoLink } from "./logo";

const NAV_LINKS = [
  { href: "/#features", label: "Features" },
  { href: "/#how-it-works", label: "How It Works" },
  { href: "/#pricing", label: "Pricing" },
  { href: "/#faq", label: "FAQ" },
] as const;

/**
 * Site header. Auth state (Sign in vs Account) is resolved client-side from
 * the Supabase session so the header stays static-friendly; when Supabase
 * is not configured it falls back to a plain "Sign in" link.
 */
export function SiteHeader() {
  // null = auth state not known yet; false immediately when Supabase is unconfigured.
  const [signedIn, setSignedIn] = useState<boolean | null>(() =>
    createClient() === null ? false : null
  );
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const supabase = createClient();
    if (!supabase) return;
    let active = true;
    supabase.auth.getUser().then(({ data }) => {
      if (active) setSignedIn(Boolean(data.user));
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      setSignedIn(Boolean(session?.user));
    });
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  const accountHref = signedIn ? "/account" : "/login";
  const accountLabel = signedIn ? "Account" : "Sign in";

  return (
    <header className="sticky top-0 z-40 border-b border-koma-border/70 bg-koma-bg/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <LogoLink />

        <nav aria-label="Primary" className="hidden items-center gap-1 md:flex">
          <ul className="flex items-center gap-1 text-sm">
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="rounded-lg px-3 py-2 text-koma-muted transition-colors hover:bg-koma-sand-soft hover:text-koma-ink"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
          <Link
            href={accountHref}
            className="ml-2 rounded-lg px-3 py-2 text-sm font-medium text-koma-muted transition-colors hover:bg-koma-sand-soft hover:text-koma-ink"
          >
            {accountLabel}
          </Link>
          <Link
            href="/#pricing"
            className="ml-2 rounded-lg bg-koma-accent px-4 py-2 text-sm font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white"
          >
            Get Started
          </Link>
        </nav>

        <button
          type="button"
          className="inline-flex items-center justify-center rounded-lg p-2 text-koma-ink transition-colors hover:bg-koma-sand-soft md:hidden"
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {menuOpen ? (
        <nav aria-label="Mobile" className="border-t border-koma-border/70 px-4 py-3 md:hidden">
          <ul className="space-y-1 text-sm">
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  onClick={() => setMenuOpen(false)}
                  className="block rounded-lg px-3 py-2.5 text-koma-muted transition-colors hover:bg-koma-sand-soft hover:text-koma-ink"
                >
                  {link.label}
                </Link>
              </li>
            ))}
            <li>
              <Link
                href={accountHref}
                onClick={() => setMenuOpen(false)}
                className="block rounded-lg px-3 py-2.5 text-koma-muted transition-colors hover:bg-koma-sand-soft hover:text-koma-ink"
              >
                {accountLabel}
              </Link>
            </li>
            <li className="pt-2">
              <Link
                href="/#pricing"
                onClick={() => setMenuOpen(false)}
                className="block rounded-lg bg-koma-accent px-4 py-2.5 text-center font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white"
              >
                Get Started
              </Link>
            </li>
          </ul>
        </nav>
      ) : null}
    </header>
  );
}
