/**
 * Koma subscription plans (paid only — there is no free plan).
 *
 * Production pricing (confirmed by the operator, December 2026):
 *   Basic  $6.99/mo   3,000 credits
 *   Plus   $14.99/mo  9,000 credits   (recommended)
 *   Pro    $26.00/mo 16,000 credits
 *
 * One successfully translated image consumes one credit. Additional credits
 * can be purchased through available top-up options. Prices/quotas may still
 * be overridden per deployment with environment variables:
 *
 *   NEXT_PUBLIC_KOMA_PLAN_<ID>_PRICE   e.g. NEXT_PUBLIC_KOMA_PLAN_PLUS_PRICE=14.99
 *   NEXT_PUBLIC_KOMA_PLAN_<ID>_CREDITS e.g. NEXT_PUBLIC_KOMA_PLAN_PLUS_CREDITS=9000
 *
 * The matching Dodo product must exist in the Dodo dashboard and its ID
 * supplied server-side (DODO_PRODUCT_BASIC / _PLUS / _PRO — see lib/dodo.ts).
 * Subscription and credit updates happen only after payment is confirmed
 * (verified Dodo webhook — see app/api/webhooks/dodo/route.ts).
 */

export interface Plan {
  id: string;
  name: string;
  /** Display price in USD per month (formatting happens at render time). */
  priceUsd: number;
  /** Image-translation credits granted per monthly cycle (1 credit = 1 image). */
  monthlyCredits: number;
  blurb: string;
  features: string[];
  recommended?: boolean;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function buildPlan(id: string, fallbackPrice: number, fallbackCredits: number, base: Omit<Plan, "id" | "priceUsd" | "monthlyCredits">): Plan {
  const key = id.toUpperCase();
  return {
    ...base,
    id,
    priceUsd: envNumber(`NEXT_PUBLIC_KOMA_PLAN_${key}_PRICE`, fallbackPrice),
    monthlyCredits: Math.round(envNumber(`NEXT_PUBLIC_KOMA_PLAN_${key}_CREDITS`, fallbackCredits)),
  };
}

export const PLANS: Plan[] = [
  buildPlan("basic", 6.99, 3000, {
    name: "Basic",
    blurb: "For everyday reading.",
    features: [
      "3,000 image translations / month",
      "1 credit per translated image",
      "All supported target languages",
      "Additional credit top-ups available",
      "Cancel anytime",
    ],
  }),
  buildPlan("plus", 14.99, 9000, {
    name: "Plus",
    blurb: "For readers following several series.",
    recommended: true,
    features: [
      "9,000 image translations / month",
      "1 credit per translated image",
      "All supported target languages",
      "Credits added on every renewal",
      "Additional credit top-ups available",
      "Cancel anytime",
    ],
  }),
  buildPlan("pro", 26, 16000, {
    name: "Pro",
    blurb: "For daily readers and long chapters.",
    features: [
      "16,000 image translations / month",
      "1 credit per translated image",
      "All supported target languages",
      "Credits added on every renewal",
      "Additional credit top-ups available",
      "Cancel anytime",
    ],
  }),
];

export function getPlan(planId: string): Plan | undefined {
  return PLANS.find((p) => p.id === planId);
}

export function formatPrice(priceUsd: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(priceUsd);
}

export function formatCredits(credits: number): string {
  return new Intl.NumberFormat("en-US").format(credits);
}
