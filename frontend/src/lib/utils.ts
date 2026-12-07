import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function fileUrl(path: string | null | undefined) {
  if (!path) return "";
  const base = import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8001";
  if (path.startsWith("http")) return path;
  return `${base}${path}`;
}

export function fmtMs(ms?: number | null) {
  if (ms == null) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}
