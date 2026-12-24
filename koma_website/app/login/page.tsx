import type { Metadata } from "next";
import Link from "next/link";
import { GoogleSignInButton } from "@/components/google-sign-in-button";
import { KomaLogo } from "@/components/logo";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to Koma with your Google account.",
};

/** Only same-site absolute paths may be used as the post-login destination. */
function safeNext(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value && value.startsWith("/") && !value.startsWith("//")) return value;
  return "/account";
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  const destination = safeNext(next);

  return (
    <main className="mx-auto flex w-full max-w-md flex-col items-center px-4 py-16 sm:py-24">
      <KomaLogo size={56} />
      <h1 className="mt-6 text-center text-2xl font-bold tracking-tight text-koma-ink sm:text-3xl">
        Sign in to Koma
      </h1>
      <p className="mt-3 text-center text-sm leading-relaxed text-koma-muted">
        We use Google sign-in only — no passwords, no registration form. Your first sign-in
        creates your account automatically.
      </p>

      <div className="mt-8 w-full">
        <GoogleSignInButton next={destination} />
      </div>

      <p className="mt-6 text-center text-xs leading-relaxed text-koma-muted">
        By continuing you agree to our{" "}
        <Link href="/terms" className="text-koma-accent hover:underline">
          Terms of Service
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="text-koma-accent hover:underline">
          Privacy Policy
        </Link>
        .
      </p>
    </main>
  );
}
