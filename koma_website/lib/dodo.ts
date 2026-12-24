// Server-only module: only import from Route Handlers / Server Components.
// (Never import from a Client Component — it reads secret env vars.)
import DodoPayments from "dodopayments";
import { PLANS, getPlan } from "./plans";

/**
 * Server-side Dodo Payments integration.
 *
 * Product IDs are per-plan environment variables (server-only):
 *   DODO_PRODUCT_STARTER, DODO_PRODUCT_READER, DODO_PRODUCT_HEAVY
 *
 * When a product ID (or the API key) is missing, `createCheckoutSession`
 * returns a typed "not_configured" result so the UI can say so honestly
 * instead of pretending checkout works.
 */

export type DodoConfigState =
  | { configured: true; client: DodoPayments }
  | { configured: false; missing: string[] };

export function getDodoClient(): DodoConfigState {
  const missing: string[] = [];
  if (!process.env.DODO_PAYMENTS_API_KEY) missing.push("DODO_PAYMENTS_API_KEY");
  if (!process.env.DODO_PAYMENTS_WEBHOOK_KEY) missing.push("DODO_PAYMENTS_WEBHOOK_KEY");
  if (missing.length > 0) return { configured: false, missing };

  const environment = process.env.DODO_PAYMENTS_ENVIRONMENT === "test_mode" ? "test_mode" : "live_mode";
  const client = new DodoPayments({
    bearerToken: process.env.DODO_PAYMENTS_API_KEY,
    webhookKey: process.env.DODO_PAYMENTS_WEBHOOK_KEY,
    environment,
  });
  return { configured: true, client };
}

export function dodoProductIdForPlan(planId: string): string | undefined {
  return process.env[`DODO_PRODUCT_${planId.toUpperCase()}`] || undefined;
}

/** Reverse lookup: Dodo product_id -> Koma plan id (webhook payloads carry product IDs). */
export function planIdForDodoProduct(productId: string | null | undefined): string | undefined {
  if (!productId) return undefined;
  for (const plan of PLANS) {
    if (dodoProductIdForPlan(plan.id) === productId) return plan.id;
  }
  return undefined;
}

export function isDodoConfiguredForPlan(planId: string): boolean {
  return Boolean(process.env.DODO_PAYMENTS_API_KEY && dodoProductIdForPlan(planId));
}

export interface CheckoutUser {
  id: string;
  email: string;
  fullName?: string | null;
}

export type CheckoutResult =
  | { ok: true; checkoutUrl: string; sessionId: string }
  | { ok: false; reason: "not_configured"; missing: string[] }
  | { ok: false; reason: "unknown_plan" }
  | { ok: false; reason: "provider_error"; message: string };

/**
 * Creates a Dodo hosted checkout session for a monthly subscription.
 * Credits are NEVER granted here — only the verified webhook grants them.
 * metadata carries our user/plan IDs so webhooks can reconcile even if the
 * customer email differs.
 */
export async function createCheckoutSession(args: {
  planId: string;
  user: CheckoutUser;
  origin: string;
}): Promise<CheckoutResult> {
  const plan = getPlan(args.planId);
  if (!plan) return { ok: false, reason: "unknown_plan" };

  const productId = dodoProductIdForPlan(plan.id);
  const dodo = getDodoClient();
  if (!dodo.configured || !productId) {
    const missing = dodo.configured ? [] : dodo.missing;
    if (!productId) missing.push(`DODO_PRODUCT_${plan.id.toUpperCase()}`);
    return { ok: false, reason: "not_configured", missing };
  }

  try {
    const session = await dodo.client.checkoutSessions.create({
      product_cart: [{ product_id: productId, quantity: 1 }],
      customer: {
        email: args.user.email,
        ...(args.user.fullName ? { name: args.user.fullName } : {}),
      },
      return_url: `${args.origin}/account?checkout=return`,
      metadata: {
        koma_user_id: args.user.id,
        koma_plan_id: plan.id,
      },
    });
    if (!session.checkout_url) {
      return { ok: false, reason: "provider_error", message: "Dodo did not return a checkout URL." };
    }
    return { ok: true, checkoutUrl: session.checkout_url, sessionId: session.session_id };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Dodo checkout creation failed.";
    return { ok: false, reason: "provider_error", message };
  }
}
