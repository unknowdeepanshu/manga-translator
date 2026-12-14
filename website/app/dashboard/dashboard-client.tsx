"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Card,
  ConnectionStatus,
  Feedback,
  PageShell,
  SkeletonCard,
  type ConnectionState,
} from "@/components/ui";
import {
  ApiStatusError,
  fetchDashboard,
  fetchHealth,
  postJson,
} from "@/lib/client-api";
import { formatTimeUtc } from "@/lib/format";
import type { DashboardData } from "@/lib/types";
import { UploadPanel } from "./upload-panel";

export function DashboardClient() {
  const router = useRouter();
  // Initial state is identical on server and client (loading skeleton).
  // Auth comes from httpOnly cookies set at sign-in; data loads after mount.
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [backendState, setBackendState] = useState<ConnectionState>("checking");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    Promise.allSettled([fetchDashboard(controller.signal), fetchHealth(controller.signal)])
      .then(([dashboardResult, healthResult]) => {
        if (controller.signal.aborted) return;
        if (dashboardResult.status === "fulfilled") {
          setData(dashboardResult.value);
          setNeedsSignIn(false);
        } else if (
          dashboardResult.reason instanceof ApiStatusError &&
          dashboardResult.reason.status === 401
        ) {
          setNeedsSignIn(true);
        } else {
          setError(
            dashboardResult.reason instanceof Error
              ? dashboardResult.reason.message
              : "Failed to load dashboard data. Please try again."
          );
        }
        setLoading(false);
        if (healthResult.status === "fulfilled") {
          const health = healthResult.value;
          const coreReady =
            health.reachable &&
            health.modules.some((m) => m.id === "ocr") &&
            health.modules.some((m) => m.id === "translation");
          setBackendState(coreReady ? "connected" : "disconnected");
        } else {
          setBackendState("disconnected");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadKey]);

  async function handleLogout() {
    await postJson("/api/auth", { action: "logout" }).catch(() => undefined);
    router.push("/login");
    router.refresh();
  }

  if (loading && !data) {
    return (
      <PageShell>
        <p className="mb-6 text-slate-600" role="status">
          Loading dashboard…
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
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-slate-900">Dashboard</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              setError(null);
              setReloadKey((k) => k + 1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100"
          >
            Sign out
          </button>
        </div>
      </div>

      <Feedback error={error} />

      <UploadPanel
        onJobFinished={() => {
          setReloadKey((k) => k + 1);
        }}
      />

      {!data ? (
        <Card>
          {needsSignIn ? (
            <p className="text-slate-600">
              You are signed out.{" "}
              <Link href="/login" className="font-medium text-blue-600 underline">
                Sign in
              </Link>{" "}
              to see your credits and translation history.
            </p>
          ) : (
            <p className="text-slate-600">Dashboard data could not be loaded.</p>
          )}
        </Card>
      ) : (
        <>
          <div className="mb-6 grid gap-6 md:grid-cols-2">
            <Card title="Account">
              <p className="mb-4 text-sm text-slate-500">{data.user.email}</p>
              <dl className="grid grid-cols-2 gap-4">
                <div>
                  <dt className="text-sm text-slate-500">Current credits</dt>
                  <dd className="text-3xl font-bold text-blue-600">{data.userInfo.credits}</dd>
                </div>
                <div>
                  <dt className="text-sm text-slate-500">Images translated</dt>
                  <dd className="text-3xl font-bold text-slate-900">
                    {data.userInfo.translatedImages}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-slate-500">Successful</dt>
                  <dd className="font-medium text-green-600">
                    {data.userInfo.successfulTranslations}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-slate-500">Failed</dt>
                  <dd className="font-medium text-red-600">{data.userInfo.failedTranslations}</dd>
                </div>
              </dl>
              <p className="mt-4 text-sm">
                <Link href="/credits" className="font-medium text-blue-600 underline">
                  View credit history or top up
                </Link>
              </p>
            </Card>

            <Card title="Recent activity">
              {data.recentActivity.length === 0 ? (
                <p className="text-slate-500">
                  No translation activity yet. Use the Koma extension on a page with images to
                  translate one.
                </p>
              ) : (
                <ul className="max-h-80 space-y-3 overflow-y-auto pr-1">
                  {data.recentActivity.slice(0, 10).map((item) => (
                    <li
                      key={item.id}
                      className={`rounded-lg border p-3 ${
                        item.success
                          ? "border-green-200 bg-green-50"
                          : "border-red-200 bg-red-50"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-medium text-slate-800">
                          {item.success
                            ? "Successful translation"
                            : item.status === "completed_with_errors"
                              ? "Completed with errors"
                              : item.status === "processing" || item.status === "queued"
                                ? "Processing…"
                                : "Failed translation"}
                        </span>
                        <time dateTime={item.timestamp} className="text-xs text-slate-500">
                          {formatTimeUtc(item.timestamp)}
                        </time>
                      </div>
                      <p className="text-xs text-slate-500">
                        Target language: {item.targetLang} · {item.imageCount}{" "}
                        {item.imageCount === 1 ? "image" : "images"} ·{" "}
                        <span className="capitalize">{item.status.replaceAll("_", " ")}</span>
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card title="Backend connection">
            <ConnectionStatus state={backendState} />
            {backendState === "disconnected" ? (
              <p className="mt-2 text-sm text-slate-500">
                The translation backend is not reachable, so the extension cannot process
                translations right now. Check Settings for the configured backend URL.
              </p>
            ) : null}
          </Card>
        </>
      )}
    </PageShell>
  );
}
