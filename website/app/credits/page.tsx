import type { Metadata } from "next";
import { CreditsClient } from "./credits-client";

export const metadata: Metadata = {
  title: "Credits — Koma Manga Translator",
  description: "Credit balance, usage and credit history.",
};

export default function CreditsPage() {
  return <CreditsClient />;
}
