import Link from "next/link";
import { PageShell } from "@/components/ui";

export default function NotFound() {
  return (
    <PageShell>
      <div className="mx-auto max-w-md text-center">
        <h1 className="mb-2 text-2xl font-semibold text-slate-900">Page not found</h1>
        <p className="mb-4 text-slate-600">The page you are looking for does not exist.</p>
        <Link
          href="/"
          className="inline-block rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition-colors hover:bg-blue-700"
        >
          Back to home
        </Link>
      </div>
    </PageShell>
  );
}
