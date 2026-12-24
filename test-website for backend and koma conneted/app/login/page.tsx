import type { Metadata } from "next";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "Sign in — Koma Manga Translator",
  description: "Sign in or create an account (fake dev authentication).",
};

export default function LoginPage() {
  return <LoginForm />;
}
