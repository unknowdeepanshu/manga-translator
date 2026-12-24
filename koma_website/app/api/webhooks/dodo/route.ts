import { NextResponse } from "next/server";
import { getDodoClient, planIdForDodoProduct } from "@/lib/dodo";
import { createAdminClient, type AdminClient } from "@/lib/supabase/admin";
import { getPlan } from "@/lib/plans";

/**
 * Dodo Payments webhook endpoint.
 *
 * Security & reliability rules implemented here:
 * - The raw body is verified with the Dodo SDK (`webhooks.unwrap`) using
 *   DODO_PAYMENTS_WEBHOOK_KEY before anything is trusted.
 * - `webhook-id` is recorded in `processed_webhooks`; duplicates return 200
 *   without re-processing. If processing fails, the row is removed so Dodo's
 *   retry actually reprocesses the event.
 * - Credit grants insert a `credit_transactions` row whose `payment_reference`
 *   is UNIQUE (the Dodo payment_id) — a retried/replayed event can never
 *   grant the same payment twice.
 * - Credits are granted ONLY here (successful subscription payments), never
 *   on checkout creation or on the browser return redirect.
 */

type Rec = Record<string, unknown>;

function asRec(value: unknown): Rec {
  return value && typeof value === "object" ? (value as Rec) : {};
}

function asStr(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function customerEmail(data: Rec): string | undefined {
  return asStr(asRec(data.customer).email)?.toLowerCase();
}

function customerId(data: Rec): string | undefined {
  return asStr(asRec(data.customer).customer_id) ?? asStr(data.customer_id);
}

function metadataUserId(data: Rec): string | undefined {
  return asStr(asRec(data.metadata).koma_user_id);
}

function metadataPlanId(data: Rec): string | undefined {
  const planId = asStr(asRec(data.metadata).koma_plan_id);
  return planId && getPlan(planId) ? planId : undefined;
}

function productId(data: Rec): string | undefined {
  const direct = asStr(data.product_id);
  if (direct) return direct;
  const cart = data.product_cart;
  if (Array.isArray(cart) && cart.length > 0) {
    return asStr(asRec(cart[0]).product_id);
  }
  return undefined;
}

function subscriptionIdOf(data: Rec): string | undefined {
  const single = asStr(data.subscription_id);
  if (single) return single;
  const multi = data.subscription_ids;
  if (Array.isArray(multi)) {
    for (const entry of multi) {
      const id = asStr(entry);
      if (id) return id;
    }
  }
  return asStr(data.subscription_id);
}

function periodStart(data: Rec): string | null {
  const raw = asStr(data.previous_billing_date) ?? asStr(data.current_period_start);
  if (!raw || Number.isNaN(new Date(raw).getTime())) return null;
  return new Date(raw).toISOString();
}

function periodEnd(data: Rec): string | null {
  const raw =
    asStr(data.next_billing_date) ??
    asStr(data.current_period_end) ??
    asStr(data.past_due_ends_at);
  if (!raw || Number.isNaN(new Date(raw).getTime())) return null;
  return new Date(raw).toISOString();
}

async function resolveUserId(admin: AdminClient, data: Rec): Promise<string | undefined> {
  const fromMetadata = metadataUserId(data);
  if (fromMetadata) return fromMetadata;

  const email = customerEmail(data);
  if (email) {
    const { data: profile } = await admin
      .from("profiles")
      .select("id")
      .eq("email", email)
      .maybeSingle();
    if (profile?.id) return profile.id as string;
  }

  const subId = subscriptionIdOf(data);
  if (subId) {
    const { data: sub } = await admin
      .from("subscriptions")
      .select("user_id")
      .eq("dodo_subscription_id", subId)
      .maybeSingle();
    if (sub?.user_id) return sub.user_id as string;
  }

  // Finally: anyone's existing grant for this subscription's payments.
  const { data: tx } = await admin
    .from("credit_transactions")
    .select("user_id")
    .like("payment_reference", `sub:${subId ?? ""}`)
    .limit(1)
    .maybeSingle();
  return (tx?.user_id as string | undefined) ?? undefined;
}

async function resolvePlanId(
  admin: AdminClient,
  data: Rec
): Promise<string | undefined> {
  const fromMetadata = metadataPlanId(data);
  if (fromMetadata) return fromMetadata;

  const fromProduct = planIdForDodoProduct(productId(data));
  if (fromProduct) return fromProduct;

  const subId = subscriptionIdOf(data);
  if (subId) {
    const { data: sub } = await admin
      .from("subscriptions")
      .select("plan_id")
      .eq("dodo_subscription_id", subId)
      .maybeSingle();
    const planId = sub?.plan_id as string | undefined;
    if (planId && getPlan(planId)) return planId;
  }
  return undefined;
}

async function upsertSubscription(
  admin: AdminClient,
  args: {
    userId: string;
    dodoSubscriptionId: string;
    dodoCustomerId?: string;
    planId?: string;
    status: string;
    periodStart: string | null;
    periodEnd: string | null;
  }
): Promise<void> {
  const row: Record<string, unknown> = {
    user_id: args.userId,
    dodo_subscription_id: args.dodoSubscriptionId,
    status: args.status,
    updated_at: new Date().toISOString(),
  };
  if (args.dodoCustomerId) row.dodo_customer_id = args.dodoCustomerId;
  if (args.planId) row.plan_id = args.planId;
  if (args.periodStart) row.current_period_start = args.periodStart;
  if (args.periodEnd) row.current_period_end = args.periodEnd;

  const { error } = await admin
    .from("subscriptions")
    .upsert(row, { onConflict: "dodo_subscription_id" });
  if (error) throw new Error(`subscription upsert failed: ${error.message}`);
}

/** Adds `delta` (may be negative) to the balance with optimistic locking. */
async function adjustBalance(admin: AdminClient, userId: string, delta: number): Promise<void> {
  await admin.from("user_credits").upsert({ user_id: userId, available_credits: 0 }, { onConflict: "user_id", ignoreDuplicates: true });
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: row } = await admin
      .from("user_credits")
      .select("available_credits")
      .eq("user_id", userId)
      .maybeSingle();
    const current = (row?.available_credits as number | undefined) ?? 0;
    const next = Math.max(0, current + delta);
    const { data: updated, error } = await admin
      .from("user_credits")
      .update({ available_credits: next, updated_at: new Date().toISOString() })
      .eq("user_id", userId)
      .eq("available_credits", current)
      .select("user_id")
      .maybeSingle();
    if (!error && updated) return;
  }
  throw new Error("credit balance update kept conflicting; will retry via webhook redelivery");
}

/**
 * Grants plan credits exactly once per payment. The UNIQUE(payment_reference)
 * insert is the idempotency guard: if it conflicts, this payment was already
 * granted (retried/duplicated webhook) and we do nothing.
 */
async function grantCreditsOnce(
  admin: AdminClient,
  args: { userId: string; planId: string; paymentReference: string }
): Promise<boolean> {
  const plan = getPlan(args.planId);
  if (!plan) return false;
  const { error } = await admin.from("credit_transactions").insert({
    user_id: args.userId,
    transaction_type: "subscription_grant",
    amount: plan.monthlyCredits,
    payment_reference: args.paymentReference,
  });
  if (error) {
    if (error.code === "23505") return false; // already granted
    throw new Error(`credit grant insert failed: ${error.message}`);
  }
  await adjustBalance(admin, args.userId, plan.monthlyCredits);
  return true;
}

async function reverseCreditsForRefund(admin: AdminClient, data: Rec): Promise<void> {
  const refundId = asStr(data.refund_id) ?? "unknown";
  const paymentId = asStr(data.payment_id);
  if (!paymentId) return;

  const { data: original } = await admin
    .from("credit_transactions")
    .select("user_id, amount, transaction_type")
    .eq("payment_reference", `pay:${paymentId}`)
    .maybeSingle();
  if (!original?.user_id) return; // refund for something we never granted

  const amount = (original.amount as number) ?? 0;
  const { error } = await admin.from("credit_transactions").insert({
    user_id: original.user_id,
    transaction_type: "refund_reversal",
    amount: -amount,
    payment_reference: `refund:${refundId}`,
  });
  if (error) {
    if (error.code === "23505") return; // already reversed
    throw new Error(`refund reversal insert failed: ${error.message}`);
  }
  await adjustBalance(admin, original.user_id as string, -amount);
}

async function handleSubscriptionEvent(
  admin: AdminClient,
  eventType: string,
  data: Rec,
  statusOverride?: string,
  grantPaymentReference?: string
): Promise<void> {
  const subId = subscriptionIdOf(data) ?? asStr(data.id);
  const userId = await resolveUserId(admin, data);
  if (!subId || !userId) {
    console.warn(`[dodo-webhook] ${eventType}: no subscription/user match, skipping`, { subId, hasUser: Boolean(userId) });
    return;
  }
  const planId = await resolvePlanId(admin, data);
  await upsertSubscription(admin, {
    userId,
    dodoSubscriptionId: subId,
    dodoCustomerId: customerId(data),
    planId,
    status: statusOverride ?? asStr(data.status) ?? "active",
    periodStart: periodStart(data),
    periodEnd: periodEnd(data),
  });

  // Credits are granted on money movement only:
  // - payment.succeeded (first charge; also carries the subscription)
  // - subscription.renewed (recurring charge, carries its payment_id)
  // subscription.active alone does NOT grant: with a trial it fires before
  // any charge. Koma plans currently have no trial, but this ordering keeps
  // grants tied to actual payments regardless.
  if (grantPaymentReference && planId) {
    await grantCreditsOnce(admin, {
      userId,
      planId,
      paymentReference: grantPaymentReference,
    });
  }
}

async function processEvent(admin: AdminClient, eventType: string, data: Rec): Promise<void> {
  switch (eventType) {
    case "payment.succeeded": {
      const paymentId = asStr(data.payment_id);
      const subId = subscriptionIdOf(data);
      if (!paymentId || !subId) return; // one-time payment — nothing to grant
      await handleSubscriptionEvent(admin, eventType, data, "active", `pay:${paymentId}`);
      return;
    }
    case "payment.failed": {
      const subId = subscriptionIdOf(data);
      if (!subId) return;
      await admin
        .from("subscriptions")
        .update({ status: "past_due", updated_at: new Date().toISOString() })
        .eq("dodo_subscription_id", subId);
      return;
    }
    case "subscription.renewed": {
      const subId = subscriptionIdOf(data);
      const paymentId = asStr(data.payment_id);
      const ref = paymentId
        ? `pay:${paymentId}`
        : `ren:${subId ?? "unknown"}:${periodEnd(data) ?? "unknown"}`;
      await handleSubscriptionEvent(admin, eventType, data, "active", ref);
      return;
    }
    case "subscription.active":
    case "subscription.updated":
    case "subscription.plan_changed":
    case "subscription.unpaused":
      await handleSubscriptionEvent(admin, eventType, data);
      return;
    case "subscription.past_due":
      await handleSubscriptionEvent(admin, eventType, data, "past_due");
      return;
    case "subscription.on_hold":
      await handleSubscriptionEvent(admin, eventType, data, "on_hold");
      return;
    case "subscription.paused":
      await handleSubscriptionEvent(admin, eventType, data, "paused");
      return;
    case "subscription.cancelled":
      await handleSubscriptionEvent(admin, eventType, data, "cancelled");
      return;
    case "subscription.expired":
      await handleSubscriptionEvent(admin, eventType, data, "expired");
      return;
    case "subscription.failed":
      await handleSubscriptionEvent(admin, eventType, data, "failed");
      return;
    case "refund.succeeded":
      await reverseCreditsForRefund(admin, data);
      return;
    default:
      // payment.processing/cancelled, disputes, invoices, etc.: acknowledged
      // but no credit/subscription change is required for Koma.
      return;
  }
}

export async function POST(request: Request) {
  const dodo = getDodoClient();
  if (!dodo.configured) {
    return NextResponse.json(
      { error: "Dodo webhook is not configured (missing webhook/API key)." },
      { status: 503 }
    );
  }
  const admin = createAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Database is not configured." }, { status: 503 });
  }

  const rawBody = await request.text();
  const webhookId = request.headers.get("webhook-id") ?? undefined;

  let event: { type: string; data: unknown };
  try {
    event = dodo.client.webhooks.unwrap(rawBody, {
      headers: {
        "webhook-id": request.headers.get("webhook-id") ?? "",
        "webhook-signature": request.headers.get("webhook-signature") ?? "",
        "webhook-timestamp": request.headers.get("webhook-timestamp") ?? "",
      },
    }) as { type: string; data: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  // Idempotency: claim this webhook_id first. A duplicate delivery returns
  // 200 immediately. If processing fails we delete the claim so Dodo's
  // retry reprocesses it.
  if (webhookId) {
    const { error } = await admin
      .from("processed_webhooks")
      .insert({ webhook_id: webhookId, event_type: event.type });
    if (error) {
      if (error.code === "23505") {
        return NextResponse.json({ received: true, duplicate: true });
      }
      return NextResponse.json({ error: "Could not record webhook." }, { status: 500 });
    }
  }

  try {
    await processEvent(admin, event.type, asRec(event.data));
  } catch (error) {
    console.error("[dodo-webhook] processing failed:", error);
    if (webhookId) {
      await admin.from("processed_webhooks").delete().eq("webhook_id", webhookId);
    }
    return NextResponse.json({ error: "Processing failed; please retry." }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
