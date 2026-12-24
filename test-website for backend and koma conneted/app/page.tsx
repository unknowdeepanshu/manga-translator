import type { Metadata } from "next";
import Link from "next/link";
import { Card, PageShell } from "@/components/ui";

export const metadata: Metadata = {
  title: "Koma Manga Translator — Account",
  description:
    "Sign in to view your translation credits, usage history and account settings.",
};

/**
 * Landing page (Server Component). Previously `/` had no page at all and
 * returned a 404.
 */
export default function HomePage() {
  return (
    <PageShell>
      <div className="mx-auto max-w-3xl text-center">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
          Your translations, credits and account in one place
        </h1>
        <p className="mt-4 text-slate-600">
          The Koma Chrome extension detects images on the page and sends them
          to the translation backend. This website is where you sign in and
          keep track of your credit balance and translation history.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            href="/login"
            className="rounded-lg bg-blue-600 px-5 py-2.5 font-medium text-white transition-colors hover:bg-blue-700"
          >
            Sign in
          </Link>
          <Link
            href="/dashboard"
            className="rounded-lg border border-slate-300 bg-white px-5 py-2.5 font-medium text-slate-700 transition-colors hover:bg-slate-100"
          >
            Go to dashboard
          </Link>
        </div>
      </div>

      <div className="mt-10 grid gap-6 md:grid-cols-3">
        <Card title="For the extension">
          <ul className="list-inside list-disc space-y-1 text-sm text-slate-600">
            <li>Image detection and selection</li>
            <li>Sending images to the backend</li>
            <li>Translation progress and results overlay</li>
          </ul>
        </Card>
        <Card title="On this website">
          <ul className="list-inside list-disc space-y-1 text-sm text-slate-600">
            <li>Account sign-in</li>
            <li>Credit balance and top-ups</li>
            <li>Translation history and usage</li>
          </ul>
        </Card>
        <Card title="On the backend">
          <ul className="list-inside list-disc space-y-1 text-sm text-slate-600">
            <li>OCR and text detection</li>
            <li>Translation jobs and their status</li>
            <li>Rendered translated images</li>
          </ul>
        </Card>
      </div>
    </PageShell>
  );
}
