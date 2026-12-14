import type { Metadata } from "next";
import { SettingsClient } from "./settings-client";

export const metadata: Metadata = {
  title: "Settings — Koma Manga Translator",
  description: "Backend connection settings and developer credit tools.",
};

export default function SettingsPage() {
  return <SettingsClient />;
}
