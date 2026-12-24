"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, Feedback, PageShell, SkeletonCard } from "@/components/ui";
import { ApiStatusError, fetchCredits, postJson } from "@/lib/client-api";
import { formatDateTimeUtc } from "@/lib/format";
import type { CreditsData } from "@/lib/types";

interface TopUpResponse {
  success?: boolean;
  balance?: number;
  message?: string;
  error?: string;
}

const CREDIT_AMOUNTS = [100, 500] as const;

export function CreditsClient() {
  const [data, setData] = useState<CreditsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [buyingPack, setBuyingPack] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchCredits(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          setData(result);
          setLoading(false);
        }
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiStatusError && err.status === 401) {
          setNeedsSignIn(true);
        } else {
          setError(err instanceof Error ? err.message : "Failed to load credits data.");
        }
        setLoading(false);
      }
    );
    return () => controller.abort();
  }, []);

  async function handleTopUp(amount: number) {
    setError(null);
    setSuccess(null);
    setBuyingPack(String(amount));
    try {
      const { ok, data: result } = await postJson<TopUpResponse>("/api/credits", {
        action: "topup",
        amount,
      });
      if (!ok || !result.success) {
        setError(result.error || "Top-up failed.");
        return;
      }
      setSuccess(result.message || `Added ${amount} credits.`);
      // Re-read from the backend so the balance/history always match the ledger.
      setData(await fetchCredits());
    } catch {
      setError("Connection error while topping up.");
    } finally {
      setBuyingPack(null);
    }
  }

  if (loading && !data) {
    return (
      <PageShell>
        <p className="mb-6 text-slate-600" role="status">
          Loading credits…
        </p>
        <div className="grid gap-6 md:grid-cols-2">
          <SkeletonCard />
          <SkeletonCard />
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <h1 className="mb-6 text-2xl font-bold text-slate-900">Credits</h1>
      <Feedback error={error} success={success} />

      {needsSignIn && !data ? (
        <Card>
          <p className="text-slate-600">
            You are signed out.{" "}
            <Link href="/login" className="font-medium text-blue-600 underline">
              Sign in
            </Link>{" "}
            to see your credit balance.
          </p>
        </Card>
      ) : !data ? (
        <Card>
          <p className="text-slate-600">Credit data could not be loaded.</p>
        </Card>
      ) : (
        <>
          <div className="mb-6 grid gap-6 md:grid-cols-2">
            <Card title="Current balance">
              <p className="text-3xl font-bold text-green-600">{data.balance} credits</p>
              <p className="mt-2 text-sm text-slate-500">
                {data.costPerImage} credit{data.costPerImage === 1 ? "" : "s"} per translated
                image, charged by the backend when a job starts and refunded for unfinished
                images. New accounts start with a signup bonus.
              </p>
              <p className="mt-1 text-sm text-slate-500">{data.user.email}</p>
            </Card>

            <Card title="Translation usage">
              <dl className="grid grid-cols-3 gap-4">
                <div>
                  <dt className="text-sm text-slate-500">Translated</dt>
                  <dd className="text-2xl font-bold text-slate-900">{data.translatedImages}</dd>
                </div>
                <div>
                  <dt className="text-sm text-slate-500">Successful</dt>
                  <dd className="text-lg font-medium text-green-600">
                    {data.successfulTranslations}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-slate-500">Failed</dt>
                  <dd className="text-lg font-medium text-red-600">{data.failedTranslations}</dd>
                </div>
              </dl>
            </Card>
          </div>

          <Card title="Credit history" className="mb-6">
            {data.history.length === 0 ? (
              <p className="text-slate-500">No credit activity yet.</p>
            ) : (
              <ul className="max-h-80 space-y-2 overflow-y-auto pr-1">
                {data.history.slice(0, 20).map((entry) => (
                  <li
                    key={entry.id}
                    className={`rounded-lg border p-3 text-sm ${
                      entry.type === "spent"
                        ? "border-red-200 bg-red-50"
                        : entry.type === "earned"
                          ? "border-blue-200 bg-blue-50"
                          : "border-green-200 bg-green-50"
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={
                          entry.type === "spent"
                            ? "font-medium text-red-700"
                            : entry.type === "earned"
                              ? "font-medium text-blue-700"
                              : "font-medium text-green-700"
                        }
                      >
                        {entry.type === "spent"
                          ? "Used"
                          : entry.type === "earned"
                            ? "Refunded"
                            : "Added"}
                      </span>
                      <span className="text-slate-600">
                        {entry.amount > 0 ? `+${entry.amount}` : entry.amount} credits
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">{entry.description}</p>
                    <p className="text-xs text-slate-400">
                      <time dateTime={entry.timestamp}>{formatDateTimeUtc(entry.timestamp)}</time>
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Add test credits">
            <p className="mb-4 text-sm text-slate-500">
              Testing environment: credits are added directly by the backend (no payment
              provider) and recorded in your history below.
            </p>
            <div className="flex flex-wrap gap-3">
              {CREDIT_AMOUNTS.map((amount) => (
                <button
                  key={amount}
                  type="button"
                  disabled={buyingPack !== null}
                  onClick={() => void handleTopUp(amount)}
                  className="rounded-lg bg-green-600 px-4 py-2 font-medium text-white transition-colors hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {buyingPack === String(amount) ? "Adding…" : `Add ${amount} credits`}
                </button>
              ))}
            </div>
          </Card>
        </>
      )}
    </PageShell>
  );
}
