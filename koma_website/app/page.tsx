import type { Metadata } from "next";
import Link from "next/link";
import {
  BookOpen,
  Chrome,
  Globe,
  Image as ImageIcon,
  MousePointerClick,
  Puzzle,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";
import { ProductDemo } from "@/components/product-demo";
import { PricingSection } from "@/components/pricing";
import { FaqSection } from "@/components/faq";
import { Reveal } from "@/components/reveal";
import { PLANS, formatPrice } from "@/lib/plans";

const LOWEST_PRICE = formatPrice(Math.min(...PLANS.map((p) => p.priceUsd))); const CHROME_EXTENSION_URL = process.env.NEXT_PUBLIC_CHROME_EXTENSION_URL || "https://chromewebstore.google.com/search/Koma";

export const metadata: Metadata = {
  title: "Koma — Read Manhwa in Your Language",
  description:
    "Translate manhwa pages directly in your browser. Break language barriers and enjoy your favourite stories in the language you understand.",
};

const FEATURES = [
  {
    icon: BookOpen,
    title: "Manhwa Translation",
    text: "Translate text from manhwa images directly in your browser — no downloads, no separate editor, no uploading pages to random tools.",
  },
  {
    icon: Globe,
    title: "Multiple Languages",
    text: "The source language is detected automatically. Translate into English, Español, Français, Deutsch, Português, Italiano, Bahasa Indonesia, Tiếng Việt, ไทย, 日本語, 한국어, or 简体中文.",
  },
  {
    icon: ImageIcon,
    title: "Original Artwork Preserved",
    text: "Koma displays translated text as an overlay on the original artwork. The page you are reading is never redrawn or replaced with a flattened copy.",
  },
  {
    icon: Zap,
    title: "Easy Browser Experience",
    text: "Everything happens where you already read. Select the pages you want, choose a language, and keep reading — right on the site you're on.",
  },
  {
    icon: MousePointerClick,
    title: "Simple Workflow",
    text: "Select, translate, continue reading. Koma even lets you fine-tune the translated text and its placement without re-running anything.",
  },
  {
    icon: ShieldCheck,
    title: "Private by Design",
    text: "Koma does not permanently store your comic images or keep a reading history. Images are processed temporarily and then discarded.",
  },
];

const STEPS = [
  {
    icon: Puzzle,
    title: "Install the Koma Chrome extension",
    text: "Add Koma to Chrome and sign in with Google. It takes less than a minute.",
  },
  {
    icon: BookOpen,
    title: "Open a manhwa and select a page",
    text: "Koma detects the comic images on the page. Pick the ones you want to read translated.",
  },
  {
    icon: Sparkles,
    title: "Choose your language and translate",
    text: "Select your target language, hit Translate, and read the overlay in your language.",
  },
];

const TARGET_LANGUAGES = [
  "English", "Español", "Français", "Deutsch", "Português", "Italiano",
  "Bahasa Indonesia", "Tiếng Việt", "ไทย", "日本語", "한국어", "简体中文",
];

export default function HomePage() {
  return (
    <main>
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(60rem_30rem_at_50%_-10%,rgba(167,139,250,0.14),transparent_65%)]"
        />
        <div className="relative mx-auto w-full max-w-6xl px-4 pb-16 pt-16 text-center sm:px-6 sm:pt-24">
          <Reveal>
            <span className="inline-flex items-center gap-2 rounded-full border border-koma-border bg-koma-panel px-3.5 py-1.5 text-xs font-medium text-koma-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-koma-accent" />
              Manhwa translation · in your browser
            </span>
            <h1 className="mx-auto mt-6 max-w-3xl text-4xl font-bold leading-[1.08] tracking-tight text-koma-ink sm:text-6xl">
              Read Manhwa in Your Language.
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-koma-muted sm:text-lg">
              Translate manhwa pages directly in your browser. Break language barriers and
              enjoy your favourite stories in the language you understand.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/#pricing"
                className="rounded-lg bg-koma-accent px-6 py-3 text-sm font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white"
              >
                Get Started
              </Link>
              <Link
                href="/#pricing"
                className="rounded-lg border border-koma-border bg-koma-panel px-6 py-3 text-sm font-semibold text-koma-ink transition-colors hover:bg-koma-sand-soft"
              >
                Explore Plans
              </Link>
            </div>
            <p className="mt-4 text-xs text-koma-muted">
              Paid plans from {LOWEST_PRICE}/month · 1 credit per translated image · cancel anytime
            </p>
          </Reveal>

          <Reveal delay={0.15} className="mx-auto mt-14 max-w-4xl text-left">
            <ProductDemo />
          </Reveal>
        </div>
      </section>

      {/* Chrome extension — placed directly after the hero */}
      <section id="extension" className="border-y border-koma-border/70 bg-koma-panel/45 py-10 sm:py-12">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center gap-5 px-4 text-center sm:px-6 md:flex-row md:justify-between md:text-left">
          <div className="flex max-w-2xl items-center gap-4">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-koma-border bg-koma-bg text-koma-accent shadow-lg shadow-black/10">
              <Chrome className="h-7 w-7" aria-hidden="true" />
            </span>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-koma-accent">Koma for Chrome</p>
              <h2 className="mt-1 text-xl font-bold tracking-tight text-koma-ink sm:text-2xl">Bring translations to your reading page.</h2>
              <p className="mt-1 text-sm leading-relaxed text-koma-muted">Install the extension, open a manhwa, and translate without leaving your browser.</p>
            </div>
          </div>
          <Link
            href={CHROME_EXTENSION_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-koma-accent px-6 py-3 text-sm font-semibold text-koma-bg shadow-lg shadow-koma-accent/15 transition hover:-translate-y-0.5 hover:bg-koma-accent-dark hover:text-white"
          >
            Add to Chrome <Chrome className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </section>

      {/* Product visuals */}
      <section className="border-b border-koma-border/60 py-20 sm:py-24">
        <div className="mx-auto grid w-full max-w-6xl items-center gap-10 px-4 sm:px-6 lg:grid-cols-[0.85fr_1.15fr] lg:gap-16">
          <Reveal className="max-w-xl">
            <span className="text-xs font-semibold uppercase tracking-[0.2em] text-koma-accent">Read, don't edit</span>
            <h2 className="mt-4 text-3xl font-bold leading-tight tracking-tight text-koma-ink sm:text-4xl">
              The story stays the same. The language changes.
            </h2>
            <p className="mt-4 leading-relaxed text-koma-muted">
              Koma places translated text over the page you are already reading, so the original
              comic artwork remains visible while the dialogue becomes easier to understand.
            </p>
            <ul className="mt-6 space-y-3 text-sm text-koma-muted">
              <li className="flex items-center gap-3"><span className="h-1.5 w-1.5 rounded-full bg-koma-accent" /> Original artwork stays in the page</li>
              <li className="flex items-center gap-3"><span className="h-1.5 w-1.5 rounded-full bg-koma-accent" /> Translated text appears as an overlay</li>
              <li className="flex items-center gap-3"><span className="h-1.5 w-1.5 rounded-full bg-koma-accent" /> Adjust text placement when needed</li>
            </ul>
          </Reveal>
          <Reveal delay={0.12}>
            <div className="relative overflow-hidden rounded-[1.75rem] border border-koma-border bg-[#17151d] p-4 shadow-[0_28px_90px_rgba(0,0,0,0.28)] sm:p-6">
              <div className="mb-4 flex items-center justify-between">
                <span className="text-xs font-medium text-white/55">Koma · live page preview</span>
                <span className="rounded-full border border-emerald-300/20 bg-emerald-300/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-200">TRANSLATED</span>
              </div>
              <div className="grid grid-cols-[0.8fr_1.2fr] gap-3 sm:gap-4">
                <div className="relative min-h-[250px] overflow-hidden rounded-xl bg-gradient-to-b from-[#d8b7a4] via-[#8e6471] to-[#282536] sm:min-h-[320px]">
                  <div className="absolute inset-x-0 top-0 h-1/2 bg-[radial-gradient(ellipse_at_65%_35%,#f5d7c2_0%,#a56f7c_42%,transparent_70%)]" />
                  <div className="absolute bottom-0 left-[22%] h-[65%] w-[58%] rounded-t-[48%] bg-gradient-to-b from-[#29283b] to-[#101018]" />
                  <div className="absolute bottom-[48%] left-[40%] h-16 w-14 rounded-[48%] bg-[#e7bda8] shadow-xl" />
                  <div className="absolute left-2 top-3 max-w-[90%] rounded-xl bg-white/90 px-2.5 py-2 text-[10px] font-semibold leading-snug text-zinc-800 shadow-lg">Original dialogue</div>
                  <span className="absolute bottom-2 left-2 rounded bg-black/45 px-2 py-1 text-[9px] text-white/75">Original page</span>
                </div>
                <div className="relative min-h-[250px] overflow-hidden rounded-xl bg-gradient-to-b from-[#d8b7a4] via-[#8e6471] to-[#282536] sm:min-h-[320px]">
                  <div className="absolute inset-x-0 top-0 h-1/2 bg-[radial-gradient(ellipse_at_65%_35%,#f5d7c2_0%,#a56f7c_42%,transparent_70%)]" />
                  <div className="absolute bottom-0 left-[22%] h-[65%] w-[58%] rounded-t-[48%] bg-gradient-to-b from-[#29283b] to-[#101018]" />
                  <div className="absolute bottom-[48%] left-[40%] h-16 w-14 rounded-[48%] bg-[#e7bda8] shadow-xl" />
                  <div className="absolute left-2 top-3 max-w-[92%] rounded-xl border border-black/5 bg-white px-2.5 py-2 text-[10px] font-semibold leading-snug text-zinc-800 shadow-lg">“I thought I would never see you again.”</div>
                  <span className="absolute bottom-2 left-2 rounded bg-black/45 px-2 py-1 text-[9px] text-white/75">Koma overlay</span>
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/20 px-3 py-3">
                <div><p className="text-xs font-semibold text-white">Original art preserved</p><p className="mt-0.5 text-[10px] text-white/50">Translation displayed over the reading page</p></div>
                <span className="rounded-lg bg-koma-accent/20 px-3 py-2 text-[10px] font-semibold text-[#c9b8ff]">English ↗</span>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="scroll-mt-20 border-t border-koma-border/60 py-20 sm:py-24">
        <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
          <Reveal className="mx-auto max-w-2xl text-center">
            <h2 className="text-3xl font-bold tracking-tight text-koma-ink sm:text-4xl">
              Built for reading, not for editing files
            </h2>
            <p className="mt-4 text-koma-muted">
              Koma sits on top of the page you’re already reading and translates right there.
            </p>
          </Reveal>

          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((feature, i) => (
              <Reveal key={feature.title} delay={(i % 3) * 0.08}>
                <article className="h-full rounded-2xl border border-koma-border bg-koma-panel p-6 transition-colors hover:border-koma-accent/40 hover:bg-koma-sand-soft/50">
                  <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-koma-accent/12 text-koma-accent">
                    <feature.icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <h3 className="mt-4 text-base font-semibold text-koma-ink">{feature.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-koma-muted">{feature.text}</p>
                </article>
              </Reveal>
            ))}
          </div>

          <Reveal className="mt-10">
            <div className="rounded-2xl border border-koma-border bg-koma-panel px-6 py-6">
              <p className="text-sm font-medium text-koma-ink">Translate into</p>
              <ul className="mt-3 flex flex-wrap gap-2" aria-label="Supported target languages">
                {TARGET_LANGUAGES.map((lang) => (
                  <li
                    key={lang}
                    className="rounded-full bg-koma-sand px-3 py-1 text-xs text-koma-muted"
                  >
                    {lang}
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        </div>
      </section>

      {/* How it works */}
      <section id="how-it-works" className="scroll-mt-20 border-t border-koma-border/60 bg-koma-panel/30 py-20 sm:py-24">
        <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
          <Reveal className="mx-auto max-w-2xl text-center">
            <h2 className="text-3xl font-bold tracking-tight text-koma-ink sm:text-4xl">How it works</h2>
            <p className="mt-4 text-koma-muted">From installation to reading in your language in three steps.</p>
          </Reveal>

          <ol className="mt-12 grid gap-5 md:grid-cols-3">
            {STEPS.map((step, i) => (
              <Reveal key={step.title} delay={i * 0.1}>
                <li className="relative h-full rounded-2xl border border-koma-border bg-koma-panel p-6">
                  <span className="absolute right-5 top-4 text-4xl font-bold text-koma-sand" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-koma-accent/12 text-koma-accent">
                    <step.icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <h3 className="mt-4 text-base font-semibold text-koma-ink">{step.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-koma-muted">{step.text}</p>
                </li>
              </Reveal>
            ))}
          </ol>

          <Reveal className="mt-10">
            <div className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-koma-border bg-koma-bg px-6 py-5 sm:flex-row sm:items-center">
              <div>
                <p className="text-sm font-semibold text-koma-ink">Supported content</p>
                <p className="mt-1 text-sm text-koma-muted">
                  <span className="font-medium text-koma-accent">Currently supported: manhwa.</span>{" "}
                  Manga, manhua, and additional comic formats are planned for future updates.
                </p>
              </div>
              <Link
                href="/#pricing"
                className="shrink-0 rounded-lg bg-koma-accent px-5 py-2.5 text-sm font-semibold text-koma-bg transition-colors hover:bg-koma-accent-dark hover:text-white"
              >
                Get Started
              </Link>
            </div>
          </Reveal>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="scroll-mt-20 border-t border-koma-border/60 py-20 sm:py-24">
        <Reveal className="mx-auto max-w-2xl px-4 text-center sm:px-6">
          <h2 className="text-3xl font-bold tracking-tight text-koma-ink sm:text-4xl">
            Simple monthly plans
          </h2>
          <p className="mt-4 text-koma-muted">
            Every plan is paid monthly. One successfully translated image consumes one credit,
            and credits are added after each successful payment.
          </p>
        </Reveal>
        <div className="mt-14">
          <PricingSection />
        </div>
        <Reveal className="mx-auto mt-8 max-w-3xl px-4 text-center sm:px-6">
          <p className="text-xs leading-relaxed text-koma-muted">
            Subscriptions renew monthly and can be cancelled anytime from your account page.
            Additional credits are available through top-up options. Your subscription and
            credit balance are updated after payment is successfully confirmed. Subscription
            renewals, cancellations and unused-credit rules are handled according to the terms
            displayed at checkout and in your account. Secure checkout by Dodo Payments — Koma
            never sees or stores your card details.
          </p>
        </Reveal>
      </section>

      {/* FAQ */}
      <section id="faq" className="scroll-mt-20 border-t border-koma-border/60 bg-koma-panel/30 py-20 sm:py-24">
        <Reveal className="mx-auto max-w-2xl px-4 text-center sm:px-6">
          <h2 className="text-3xl font-bold tracking-tight text-koma-ink sm:text-4xl">FAQ</h2>
          <p className="mt-4 text-koma-muted">Everything you need to know before your first translation.</p>
        </Reveal>
        <div className="mt-12">
          <FaqSection />
        </div>
      </section>

    </main>
  );
}
