import Link from "next/link";
import { LogoLink } from "./logo";
import { CopyrightYear } from "./copyright-year";

const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "[support email to be added]";

export function SiteFooter() {
  return (
    <footer className="border-t border-koma-border/70 bg-koma-panel/40">
      <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <LogoLink />
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-koma-muted">
            Read manhwa in your language. Koma translates manhwa pages directly in your
            browser — sign in with Google, pick a plan, and keep reading.
          </p>
        </div>

        <nav aria-label="Product">
          <h3 className="text-sm font-semibold text-koma-ink">Product</h3>
          <ul className="mt-4 space-y-2.5 text-sm text-koma-muted">
            <li><Link className="transition-colors hover:text-koma-ink" href="/#features">Features</Link></li>
            <li><Link className="transition-colors hover:text-koma-ink" href="/#how-it-works">How It Works</Link></li>
            <li><Link className="transition-colors hover:text-koma-ink" href="/#pricing">Pricing</Link></li>
            <li><Link className="transition-colors hover:text-koma-ink" href="/#faq">FAQ</Link></li>
          </ul>
        </nav>

        <nav aria-label="Legal">
          <h3 className="text-sm font-semibold text-koma-ink">Legal</h3>
          <ul className="mt-4 space-y-2.5 text-sm text-koma-muted">
            <li><Link className="transition-colors hover:text-koma-ink" href="/terms">Terms of Service</Link></li>
            <li><Link className="transition-colors hover:text-koma-ink" href="/privacy">Privacy Policy</Link></li>
          </ul>
        </nav>

        <nav aria-label="Support">
          <h3 className="text-sm font-semibold text-koma-ink">Support</h3>
          <ul className="mt-4 space-y-2.5 text-sm text-koma-muted">
            <li>
              {process.env.NEXT_PUBLIC_SUPPORT_EMAIL ? (
                <a className="transition-colors hover:text-koma-ink" href={`mailto:${SUPPORT_EMAIL}`}>
                  {SUPPORT_EMAIL}
                </a>
              ) : (
                <span>{SUPPORT_EMAIL}</span>
              )}
            </li>
            <li><Link className="transition-colors hover:text-koma-ink" href="/account">Your account</Link></li>
          </ul>
        </nav>
      </div>

      <div className="border-t border-koma-border/70">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-5 text-xs text-koma-muted sm:px-6">
          <p>© <CopyrightYear /> Koma. All rights reserved.</p>
          <p>Manhwa is currently supported. Manga and manhua are planned for future updates.</p>
        </div>
      </div>
    </footer>
  );
}
