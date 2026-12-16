import { useEffect, useMemo, useRef, useState } from 'react';
import { imageStore } from '~/stores/image-store';
import {
  CAPTURE_VISIBILITY_EVENT,
  resolveCandidateElementForCapture,
  stitchScreenshotSlices,
  visibleRectOf,
  type Slice,
} from '~/services/image-extractor';
import { captureVisibleRegion, loadImage, sleep } from '~/services/screenshot-capture';
import { KButton } from './ui';

interface Props {
  candidateId: string;
  onClose: () => void;
  /** Stitched blob ready: parent stores it and enters the translation workflow. */
  onCaptured: (candidateId: string, blob: Blob) => void;
}

interface Section {
  url: string;
  topCss: number;
  heightCss: number;
  widthCss: number;
}

interface Interval { start: number; end: number }

function mergeIntervals(sections: Section[]): Interval[] {
  const sorted = sections
    .map((s) => ({ start: s.topCss, end: s.topCss + s.heightCss }))
    .sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const iv of sorted) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end + 1) last.end = Math.max(last.end, iv.end);
    else merged.push({ ...iv });
  }
  return merged;
}

/**
 * Manual screenshot recovery for one selected candidate: the user scrolls
 * the reader themselves and captures each visible section; sections are
 * tracked in image-local coordinates (same identity/coverage rules as
 * automatic capture) and stitched only once coverage is verified
 * complete. This is a recovery mode over the same screenshot mechanism —
 * no other acquisition method is substituted.
 */
export function ManualCapture({ candidateId, onClose, onCaptured }: Props) {
  const [sections, setSections] = useState<Section[]>([]);
  const [totalHeightCss, setTotalHeightCss] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const sectionsRef = useRef<Section[]>([]);
  sectionsRef.current = sections;

  useEffect(() => () => {
    sectionsRef.current.forEach((s) => URL.revokeObjectURL(s.url));
  }, []);

  const coverage = useMemo(() => {
    const merged = mergeIntervals(sections);
    const covered = merged.reduce((sum, iv) => sum + (iv.end - iv.start), 0);
    const gaps: Interval[] = [];
    if (totalHeightCss) {
      let cursor = 0;
      for (const iv of merged) {
        if (iv.start > cursor + 1) gaps.push({ start: cursor, end: Math.min(iv.start, totalHeightCss) });
        cursor = Math.max(cursor, iv.end);
      }
      if (cursor < totalHeightCss - 1) gaps.push({ start: cursor, end: totalHeightCss });
    }
    return { merged, covered, gaps };
  }, [sections, totalHeightCss]);

  const complete = totalHeightCss !== null && coverage.gaps.length === 0 && coverage.covered >= totalHeightCss - 2;

  const captureSection = async () => {
    setBusy(true);
    setMessage(null);
    setHidden(true);
    window.dispatchEvent(new CustomEvent(CAPTURE_VISIBILITY_EVENT, { detail: { active: true } }));
    try {
      const rec = imageStore.get(candidateId);
      if (!rec) throw new Error('This image is no longer detected. Rescan and retry.');
      await sleep(180); // let the hidden UI re-render before capturing
      const el = await resolveCandidateElementForCapture(rec);
      const rect = el.getBoundingClientRect();
      if (rect.width > window.innerWidth + 2) {
        throw new Error(`Image (${Math.round(rect.width)}px wide) is wider than the viewport; zoom out so the whole width is visible, then capture.`);
      }
      if (totalHeightCss !== null && Math.abs(rect.height - totalHeightCss) > 4) {
        throw new Error(`Image height changed during manual capture (was ${Math.round(totalHeightCss)}px, now ${Math.round(rect.height)}px); sections cannot be stitched safely. Start over.`);
      }
      setTotalHeightCss(rect.height);
      const visible = visibleRectOf(el);
      if (!visible) throw new Error('The image is not visible right now. Scroll it into view, then capture again.');
      const blob = await captureVisibleRegion(visible);
      const url = URL.createObjectURL(blob);
      const section: Section = {
        url,
        topCss: Math.max(0, visible.y - rect.y),
        heightCss: visible.height,
        widthCss: visible.width,
      };
      setSections((prev) => [...prev, section]);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      window.dispatchEvent(new CustomEvent(CAPTURE_VISIBILITY_EVENT, { detail: { active: false } }));
      setHidden(false);
      setBusy(false);
    }
  };

  const finish = async () => {
    if (!complete || !totalHeightCss) {
      setMessage('Coverage is incomplete — capture the missing sections first (see gaps below).');
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const sorted = [...sections].sort((a, b) => a.topCss - b.topCss);
      const slices: Slice[] = [];
      let covered = 0;
      for (const sec of sorted) {
        const skipTopCss = Math.max(0, covered - sec.topCss);
        const newHeightCss = sec.topCss + sec.heightCss - Math.max(covered, sec.topCss);
        if (newHeightCss <= 0) continue;
        slices.push({
          img: await loadImage(sec.url),
          objectUrl: sec.url,
          skipTopCss,
          newHeightCss,
          visibleHeightCss: sec.heightCss,
          viewportWidthCss: sec.widthCss,
        });
        covered = Math.max(covered, sec.topCss + sec.heightCss);
      }
      const blob = await stitchScreenshotSlices(slices);
      onCaptured(candidateId, blob);
    } catch (e) {
      setMessage(`Stitching failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    sections.forEach((s) => URL.revokeObjectURL(s.url));
    setSections([]);
    onClose();
  };

  const pct = totalHeightCss ? Math.min(100, Math.round((coverage.covered / totalHeightCss) * 100)) : 0;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-3 z-[2147483647] flex justify-center px-3" style={{ display: hidden ? 'none' : undefined }}>
      <div
        role="dialog"
        aria-label="Manual screenshot capture"
        className="pointer-events-auto w-[min(540px,94vw)] rounded-2xl border border-koma-border bg-koma-panel p-3 shadow-[0_8px_32px_rgba(0,0,0,0.45)]"
      >
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[13px] font-semibold">Manual screenshot capture</span>
          <button type="button" onClick={cancel} disabled={busy} aria-label="Cancel manual capture" className="text-koma-muted hover:text-koma-ink disabled:opacity-40">×</button>
        </div>
        <p className="mb-2 text-[11px] leading-relaxed text-koma-muted">
          Scroll the reader so the image section you want is visible, then capture it. Repeat for every section;
          the image is stitched only when coverage is complete.
        </p>
        <div className="mb-1 h-2 overflow-hidden rounded bg-koma-sand" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Capture coverage">
          <div className="h-full bg-koma-accent transition-all" style={{ width: `${pct}%` }} />
        </div>
        <p className="mb-2 text-[11px] text-koma-muted">
          {totalHeightCss
            ? `${Math.round(coverage.covered)} / ${Math.round(totalHeightCss)}px covered (${pct}%) · ${sections.length} section(s)`
            : 'No sections captured yet.'}
          {coverage.gaps.length > 0 && totalHeightCss
            ? ` · Missing: ${coverage.gaps.map((g) => `${Math.round(g.start)}–${Math.round(g.end)}px`).join(', ')}`
            : ''}
        </p>
        {message && (
          <p className="mb-2 rounded-lg bg-red-50 px-2.5 py-1.5 text-[11px] text-koma-danger ring-1 ring-red-100" role="alert">{message}</p>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <KButton variant="secondary" disabled={busy} onClick={() => void captureSection()}>
            {busy ? 'Capturing…' : 'Capture visible section'}
          </KButton>
          <KButton variant="primary" disabled={busy || !complete} onClick={() => void finish()}>
            Finish &amp; stitch
          </KButton>
          <button type="button" onClick={cancel} disabled={busy} className="ml-auto rounded px-2 py-1 text-[11px] text-koma-muted hover:text-koma-ink disabled:opacity-40 cursor-pointer">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
