import { Check } from "lucide-react";
import { PLANS, formatCredits, formatPrice } from "@/lib/plans";
import { PurchaseButton } from "./purchase-button";
import { Reveal } from "./reveal";

export function PricingSection() {
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 sm:px-6 lg:grid-cols-3">
      {PLANS.map((plan, index) => (
        <Reveal key={plan.id} delay={index * 0.08}>
          <article
            className={
              plan.recommended
                ? "relative flex h-full flex-col rounded-2xl border border-koma-accent/60 bg-koma-panel p-7 shadow-[0_20px_60px_rgba(139,92,246,0.18)] transition-shadow hover:shadow-[0_24px_70px_rgba(139,92,246,0.28)]"
                : "flex h-full flex-col rounded-2xl border border-koma-border bg-koma-panel p-7 transition-colors hover:border-koma-border/60 hover:bg-koma-sand-soft/60"
            }
          >
            {plan.recommended ? (
              <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-koma-accent px-3 py-1 text-xs font-semibold text-koma-bg">
                Most popular
              </span>
            ) : null}

            <h3 className="text-lg font-semibold text-koma-ink">{plan.name}</h3>
            <p className="mt-1 text-sm text-koma-muted">{plan.blurb}</p>

            <p className="mt-6 flex items-baseline gap-1.5">
              <span className="text-4xl font-bold tracking-tight text-koma-ink">
                {formatPrice(plan.priceUsd)}
              </span>
              <span className="text-sm text-koma-muted">/ month</span>
            </p>
            <p className="mt-2 text-sm font-medium text-koma-accent">
              {formatCredits(plan.monthlyCredits)} image credits every month
            </p>

            <ul className="mt-6 flex-1 space-y-2.5 text-sm text-koma-muted">
              {plan.features.map((feature) => (
                <li key={feature} className="flex items-start gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-koma-accent" aria-hidden="true" />
                  <span>{feature}</span>
                </li>
              ))}
            </ul>

            <div className="mt-8">
              <PurchaseButton plan={plan} recommended={plan.recommended} />
            </div>
          </article>
        </Reveal>
      ))}
    </div>
  );
}
