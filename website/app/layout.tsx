import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";

export const metadata: Metadata = {
  title: "Koma Manga Translator",
  description: "Account dashboard: credits, translation history and settings.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    /*
      suppressHydrationWarning is scoped to <html> ONLY — not a blanket fix.

      Root cause of the reported "js-focus-visible" / "data-js-focus-visible"
      mismatch: those attributes are added to <html> before React hydrates by
      the `focus-visible` polyfill, which is injected by a browser extension
      (it appears in no dependency, script or component in this codebase —
      verified by grep — and the Koma extension injects no such attributes).
      Extensions commonly mutate <html> attributes (focus polyfills,
      Grammarly, dark-mode tools), which the server cannot predict.

      React cannot wrap the document root in Suspense, so the documented
      remedy for pre-hydration mutations of root attributes is to accept the
      DOM value on this single element. Every element below <html> still
      hydrates with full mismatch checking.
    */
    <html lang="en" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <SiteHeader />
        <div className="flex-1">{children}</div>
        <footer className="border-t border-slate-200 bg-white px-4 py-4 text-center text-xs text-slate-500">
          Koma Manga Translator — image translation is handled by the Chrome
          extension and the Python backend; this site manages your account.
        </footer>
      </body>
    </html>
  );
}
