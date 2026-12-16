import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CandidateSnapshot } from '~/stores/image-store';
import { cssForRegion, regionPlacements } from '~/services/translated-display';
import { CheckMark } from './ui';

function cssTextToStyle(cssText: string): CSSProperties {
  const out: Record<string, string> = {};
  for (const decl of cssText.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    const value = decl.slice(colon + 1).trim();
    if (prop && value) out[prop] = value;
  }
  return out as CSSProperties;
}

interface Props {
  candidate: CandidateSnapshot;
  index: number;
  onToggle: (id: string) => void;
  onRetryExtract: (id: string) => void;
  onRetryTranslate: (id: string) => void;
  onDownload: (id: string) => void;
  onToggleDisplay: (id: string, original: boolean) => void;
  onEditRegions: (id: string) => void;
  onMarkRegion: (id: string) => void;
  onView: (id: string) => void;
  /** True when this is the editor's active image: show its text overlay. */
  editingRegions: boolean;
  selectedRegionId?: string;
  onSelectRegion?: (candidateId: string, regionId: string) => void;
  onMoveRegion?: (candidateId: string, regionId: string, offsetX: number, offsetY: number) => void;
  /** Manual screenshot recovery for failed captures. */
  onManualCapture?: (id: string) => void;
}

interface ThumbDrag {
  regionId: string;
  startX: number;
  startY: number;
  baseOffsetX: number;
  baseOffsetY: number;
  dx: number;
  dy: number;
  moved: boolean;
}

export function ImagePreview(p: Props) {
  const c = p.candidate;
  const [imgError, setImgError] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const [contentBox, setContentBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [drag, setDrag] = useState<ThumbDrag | null>(null);
  const justDragged = useRef(false);

  // The thumbnail <img> uses object-contain inside a flex box, so the actual
  // image rect may be letterboxed. Measure the wrapper and compute the
  // contain rect so overlay coordinates line up at any display size.
  const naturalW = c.naturalWidth || c.width || 1;
  const naturalH = c.naturalHeight || c.height || 1;
  const showOverlay = p.editingRegions && Boolean(c.regions?.length) && !c.showingOriginal;
  useEffect(() => {
    if (!showOverlay) return;
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      const scale = Math.min(w / naturalW, h / naturalH);
      const cw = naturalW * scale;
      const ch = naturalH * scale;
      setContentBox((prev) => {
        const next = { left: (w - cw) / 2, top: (h - ch) / 2, width: cw, height: ch };
        return prev && Math.abs(prev.left - next.left) < 1 && Math.abs(prev.top - next.top) < 1 &&
          Math.abs(prev.width - next.width) < 1 && Math.abs(prev.height - next.height) < 1 ? prev : next;
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showOverlay, naturalW, naturalH]);
  const failed = c.status === 'failed' || c.status === 'extract-error';
  const done = c.status === 'done' && c.translatedUrl;
  // Priority: translated result (same source as download) > screenshot
  // capture (the stitched image that will be submitted) > original source.
  const previewSrc = c.kind === 'canvas'
    ? c.capturedUrl ?? ''
    : done && !!c.translatedUrl
      ? c.translatedUrl
      : c.capturedUrl ?? c.src;

  return (
    <div
      className={`group relative overflow-hidden rounded-xl border bg-koma-sand-soft transition-all ${c.selected ? 'border-koma-accent ring-1 ring-koma-accent' : 'border-koma-border opacity-55'}`}
    >
      <button
        type="button"
        aria-label={`${c.selected ? 'Unselect' : 'Select'} image ${p.index + 1}`}
        aria-pressed={c.selected}
        onClick={() => p.onToggle(c.id)}
        className="block w-full cursor-pointer"
      >
        <span
          ref={wrapRef}
          className="relative flex w-full items-center justify-center overflow-hidden bg-koma-sand-soft min-h-[160px]"
        >
          {previewSrc && !imgError ? (
            <img
              src={previewSrc}
              alt=""
              loading="lazy"
              onError={() => setImgError(true)}
              className="max-w-full max-h-full h-full w-full object-contain"
              draggable={false}
            />
          ) : (
            <span className="absolute inset-0 flex items-center justify-center text-[11px] text-koma-muted">
              {c.kind === 'canvas'
                ? 'Canvas image'
                : c.kind === 'screenshot'
                  ? 'Screenshot'
                  : !previewSrc
                    ? 'No source'
                    : imgError
                      ? 'Preview failed'
                      : 'Preview unavailable'}
            </span>
          )}
          {showOverlay && contentBox && (() => {
            const sx = contentBox.width / naturalW;
            const sy = contentBox.height / naturalH;
            const placements = regionPlacements(c.regions ?? [], sx, sy, naturalW, naturalH);
            return (
              <span
                className="absolute overflow-hidden"
                style={{ left: contentBox.left, top: contentBox.top, width: contentBox.width, height: contentBox.height }}
              >
                {placements.map(({ region: r, layout, x, y }) => {
                  const dragging = drag?.regionId === r.id && drag.moved;
                  const selected = p.selectedRegionId === r.id;
                  return (
                    <span
                      key={r.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`Text region: ${r.text}`}
                      title="Click to select, drag to move"
                      data-koma-region-id={r.id}
                      onPointerDown={(e) => {
                        if (e.pointerType === 'mouse' && e.button !== 0) return;
                        e.stopPropagation();
                        p.onSelectRegion?.(c.id, r.id);
                        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                        setDrag({ regionId: r.id, startX: e.clientX, startY: e.clientY, baseOffsetX: r.offsetX ?? 0, baseOffsetY: r.offsetY ?? 0, dx: 0, dy: 0, moved: false });
                      }}
                      onPointerMove={(e) => {
                        if (!drag || drag.regionId !== r.id) return;
                        const dx = e.clientX - drag.startX;
                        const dy = e.clientY - drag.startY;
                        setDrag({ ...drag, dx, dy, moved: drag.moved || Math.hypot(dx, dy) > 3 });
                      }}
                      onPointerUp={() => {
                        if (!drag || drag.regionId !== r.id) return;
                        if (drag.moved) {
                          justDragged.current = true;
                          p.onMoveRegion?.(c.id, r.id, Math.round(drag.baseOffsetX + drag.dx / sx), Math.round(drag.baseOffsetY + drag.dy / sy));
                        }
                        setDrag(null);
                      }}
                      onPointerCancel={() => setDrag(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (justDragged.current) { justDragged.current = false; return; }
                        p.onSelectRegion?.(c.id, r.id);
                      }}
                      style={{
                        ...cssTextToStyle(cssForRegion(r, layout.direction, sx, sy, layout.fontSize, layout.width, layout.height, x + (dragging ? drag.dx : 0), y + (dragging ? drag.dy : 0))),
                        background: selected ? 'rgba(167,139,250,0.14)' : 'transparent',
                        outline: selected ? '2px solid #8b5cf6' : undefined,
                        outlineOffset: selected ? 1 : undefined,
                        cursor: dragging ? 'grabbing' : 'grab',
                        touchAction: 'none',
                        pointerEvents: 'auto',
                      }}
                    >
                      {r.text}
                    </span>
                  );
                })}
              </span>
            );
          })()}
        </span>
        <span
          className={`absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-md shadow-sm ${c.selected ? 'bg-koma-accent' : 'bg-koma-sand-soft/90 ring-1 ring-koma-border'}`}
          aria-hidden="true"
        >
          {c.selected && <CheckMark />}
        </span>
        <span className="absolute bottom-1.5 left-1.5 rounded bg-koma-ink/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
          {p.index + 1} · {c.width}×{c.height}
        </span>
      </button>

      {(c.status === 'processing' || c.status === 'extracting' || c.status === 'queued') && (
        <div className="absolute inset-x-0 bottom-0 bg-koma-bg/90 px-2 py-1.5">
          <div className="mb-1 flex items-center gap-1.5 text-[10px] text-koma-ink">
            <span className="koma-spinner" aria-hidden="true" />
            <span className="truncate">{c.progressLabel ?? 'Working…'}</span>
            {typeof c.progress === 'number' && <span className="ml-auto">{Math.round(c.progress)}%</span>}
          </div>
          <div className="h-1 overflow-hidden rounded bg-koma-sand">
            <div className="h-full bg-koma-accent transition-all" style={{ width: `${c.progress ?? 8}%` }} />
          </div>
        </div>
      )}

      {failed && (
        <div className="absolute inset-x-0 bottom-0 bg-koma-bg/95 px-2 py-1.5 text-[10px] text-koma-danger">
          <div className="mb-1 line-clamp-2" title={c.error}>{c.error ?? 'Failed'}</div>
          <button
            type="button"
            onClick={() => (c.status === 'extract-error' ? p.onRetryExtract(c.id) : p.onRetryTranslate(c.id))}
            className="rounded bg-koma-accent px-2 py-0.5 font-medium text-white hover:bg-koma-accent-dark cursor-pointer"
          >
            Retry
          </button>
          {c.status === 'extract-error' && p.onManualCapture && (
            <button
              type="button"
              onClick={() => p.onManualCapture?.(c.id)}
              className="ml-1 rounded bg-koma-sand px-2 py-0.5 font-medium text-koma-ink hover:bg-koma-border cursor-pointer"
              title="Capture this image manually, section by section"
            >
              Manual capture
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1 px-1.5 py-1">
        <button
          type="button"
          onClick={() => p.onDownload(c.id)}
          className="rounded px-1.5 py-0.5 text-[10px] font-medium text-koma-ink hover:bg-koma-sand-soft cursor-pointer"
          title="Download original image"
        >
          Download
        </button>
        <button
          type="button"
          onClick={() => p.onMarkRegion(c.id)}
          className="rounded px-1.5 py-0.5 text-[10px] font-medium text-koma-ink hover:bg-koma-sand-soft cursor-pointer"
          title="Mark a region (manual fallback for text that automatic OCR missed)"
        >
          Mark
        </button>
        {done && (
          <>
            <button
              type="button"
              onClick={() => p.onToggleDisplay(c.id, !c.showingOriginal)}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium text-koma-ink hover:bg-koma-sand-soft cursor-pointer"
            >
              {c.showingOriginal ? 'Translated' : 'Original'}
            </button>
            <button
              type="button"
              onClick={() => p.onView(c.id)}
              className="rounded px-1.5 py-0.5 text-[10px] font-medium text-koma-ink hover:bg-koma-sand-soft cursor-pointer"
              title="Open the cleaned image with translated CSS overlays"
            >
              View
            </button>
            {c.regions?.length ? (
              <button
                type="button"
                onClick={() => p.onEditRegions(c.id)}
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${p.editingRegions ? 'bg-koma-accent text-white' : 'text-koma-ink hover:bg-koma-sand-soft'}`}
              >
                Edit text
              </button>
            ) : null}
          </>
        )}
        {done && !c.showingOriginal && <span className="ml-auto text-[10px] font-medium text-koma-accent-dark">Translated</span>}
      </div>
    </div>
  );
}