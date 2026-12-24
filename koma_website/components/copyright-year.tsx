"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const getYear = () => new Date().getFullYear();
const getServerYear = () => null;

/** Current year, filled in after mount (keeps prerendered pages cache-safe). */
export function CopyrightYear() {
  const year = useSyncExternalStore(subscribe, getYear, getServerYear);
  return <>{year ?? "…"}</>;
}
