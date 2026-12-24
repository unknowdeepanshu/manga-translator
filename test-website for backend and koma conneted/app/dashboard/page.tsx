import type { Metadata } from "next";
import { DashboardClient } from "./dashboard-client";

export const metadata: Metadata = {
  title: "Dashboard — Koma Manga Translator",
  description: "Credit balance, translation usage and backend connection status.",
};

export default function DashboardPage() {
  return <DashboardClient />;
}
