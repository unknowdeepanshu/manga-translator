export default function Loading() {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6" aria-label="Loading">
      <div className="mx-auto max-w-2xl animate-pulse space-y-4">
        <div className="mx-auto h-9 w-2/3 rounded-lg bg-koma-sand" />
        <div className="mx-auto h-4 w-1/2 rounded bg-koma-sand-soft" />
        <div className="mt-10 h-64 rounded-2xl bg-koma-panel" />
      </div>
    </main>
  );
}
