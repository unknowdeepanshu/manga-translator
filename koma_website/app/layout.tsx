import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Koma — Read Manhwa in Your Language",
    template: "%s — Koma",
  },
  description:
    "Translate manhwa pages directly in your browser. Break language barriers and enjoy your favourite stories in the language you understand.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // suppressHydrationWarning is scoped to <html> ONLY: browser extensions
    // (e.g. focus-visible polyfills) mutate root attributes before hydration,
    // which the server cannot predict. Everything below still hydrates with
    // full mismatch checking.
    <html lang="en" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col bg-koma-bg">
        <SiteHeader />
        <div className="flex-1">{children}</div>
        <SiteFooter />
      </body>
    </html>
  );
}
