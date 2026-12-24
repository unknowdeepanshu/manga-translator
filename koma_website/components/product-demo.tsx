import { Check, ChevronDown, Coins, Sparkles } from "lucide-react";
import { KomaLogo } from "./logo";

/**
 * Faithful recreation of the Koma Chrome extension panel (same dark panel,
 * accent, and controls as koma/components/ImageSelectionPanel.tsx) shown
 * over a manhwa reading page. Artwork is an abstract CSS illustration —
 * no third-party comic art is used on this page.
 */
export function ProductDemo() {
  return (
    <div
      className="relative overflow-hidden rounded-2xl border border-koma-border bg-koma-panel shadow-[0_24px_80px_rgba(0,0,0,0.5)]"
      role="img"
      aria-label="Preview of the Koma Chrome extension translating a manhwa page: the original Korean speech bubble is replaced by an English translation overlay while the artwork stays untouched."
    >
      {/* Browser chrome */}
      <div className="flex items-center gap-2 border-b border-koma-border bg-koma-sand-soft px-4 py-2.5">
        <span className="h-2.5 w-2.5 rounded-full bg-koma-border" />
        <span className="h-2.5 w-2.5 rounded-full bg-koma-border" />
        <span className="h-2.5 w-2.5 rounded-full bg-koma-border" />
        <span className="ml-3 hidden rounded-md bg-koma-bg px-3 py-1 text-[11px] text-koma-muted sm:block">
          manhwa.example/series/episode-127
        </span>
        <span className="ml-auto flex items-center gap-1.5 rounded-md bg-koma-accent/15 px-2 py-1 text-[11px] font-medium text-koma-accent">
          <KomaLogo size={12} /> Koma active
        </span>
      </div>

      <div className="relative grid sm:grid-cols-[1fr_300px]">
        {/* Manhwa page (abstract illustrated panels) */}
        <div className="space-y-3 bg-[#0c0c0f] p-4" aria-hidden="true">
          <div className="relative h-44 overflow-hidden rounded-lg bg-gradient-to-b from-[#3b4a6b] via-[#584a6e] to-[#8b5cf6]/60 sm:h-52">
            <div className="absolute -right-6 top-6 h-28 w-28 rounded-full bg-koma-accent/25 blur-2xl" />
            <div className="absolute bottom-0 left-8 h-24 w-14 rounded-t-full bg-[#14141a]/90" />
            <div className="absolute bottom-8 left-[4.5rem] h-8 w-8 rounded-full bg-[#14141a]/90" />
            {/* Translated bubble */}
            <div className="absolute right-4 top-4 max-w-[180px] rounded-2xl bg-white px-3 py-2 text-[11px] font-medium leading-snug text-zinc-900 shadow-lg">
              “I’ve been waiting for you all this time… did you really forget me?”
              <span className="absolute -bottom-1.5 left-5 h-3 w-3 rotate-45 bg-white" />
            </div>
            <span className="absolute bottom-2 left-2 rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-white/80">
              Original art untouched
            </span>
          </div>
          <div className="relative h-28 overflow-hidden rounded-lg bg-gradient-to-r from-[#1e2433] to-[#2b2135] sm:h-36">
            <div className="absolute left-6 top-5 max-w-[170px] rounded-xl bg-white/90 px-3 py-1.5 text-[11px] font-medium leading-snug text-zinc-900 shadow">
              “Then let’s start over — from the very first page.”
            </div>
            <div className="absolute bottom-3 right-6 h-10 w-24 rounded-full bg-koma-accent/20" />
          </div>
          <p className="flex items-center gap-1.5 text-[11px] text-koma-muted">
            <Sparkles className="h-3.5 w-3.5 text-koma-accent" />
            Translated text is shown as an overlay — the original page is never modified.
          </p>
        </div>

        {/* Koma extension panel (recreated with extension tokens) */}
        <div className="border-t border-koma-border bg-koma-bg p-4 sm:border-l sm:border-t-0" aria-hidden="true">
          <div className="flex items-center gap-2">
            <KomaLogo size={20} />
            <span className="text-[13px] font-semibold text-koma-ink">Koma</span>
            <span className="ml-auto flex items-center gap-1 rounded-md bg-koma-sand px-2 py-1 text-[11px] text-koma-muted">
              <Coins className="h-3.5 w-3.5 text-koma-accent" /> 287 credits
            </span>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-2">
            <div className="relative h-16 overflow-hidden rounded-lg border-2 border-koma-accent bg-gradient-to-b from-[#3b4a6b] to-[#8b5cf6]/50">
              <span className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-koma-accent text-koma-bg">
                <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
              </span>
            </div>
            <div className="h-16 rounded-lg border border-koma-border bg-gradient-to-b from-[#26303f] to-[#1a1a20]" />
            <div className="h-16 rounded-lg border border-koma-border bg-gradient-to-b from-[#33263f] to-[#1a1a20]" />
          </div>
          <p className="mt-2 text-[11px] text-koma-muted">3 images detected · 1 selected</p>

          <label className="mt-4 block text-[11px] font-medium uppercase tracking-wide text-koma-muted">
            Translate into
          </label>
          <div className="mt-1.5 flex items-center justify-between rounded-lg bg-koma-sand px-3 py-2 text-[13px] text-koma-ink">
            English
            <ChevronDown className="h-4 w-4 text-koma-muted" />
          </div>

          <div className="mt-3 flex items-center justify-between rounded-lg bg-koma-sand-soft px-3 py-2 text-[11px] text-koma-muted">
            <span>Cost: 1 image = 1 credit</span>
            <span className="text-koma-accent">After: 286</span>
          </div>

          <button
            type="button"
            tabIndex={-1}
            className="mt-4 w-full cursor-pointer rounded-lg bg-koma-accent px-3 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-koma-accent-dark"
          >
            Translate
          </button>
          <button
            type="button"
            tabIndex={-1}
            className="mt-2 w-full cursor-pointer rounded-lg bg-koma-sand px-3 py-2 text-[13px] font-medium text-koma-ink transition-colors hover:bg-koma-border"
          >
            Auto Detect
          </button>
        </div>
      </div>
    </div>
  );
}
