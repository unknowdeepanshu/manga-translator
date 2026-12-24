import { PageShell, SkeletonCard } from "@/components/ui";

export default function Loading() {
  return (
    <PageShell>
      <p className="mb-6 text-slate-600" role="status">
        Loading…
      </p>
      <div className="grid gap-6 md:grid-cols-2">
        <SkeletonCard />
        <SkeletonCard />
      </div>
    </PageShell>
  );
}
