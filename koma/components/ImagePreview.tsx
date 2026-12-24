import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CandidateSnapshot } from '~/stores/image-store';
import { cssForRegion, regionPlacements } from '~/services/translated-display';
import { imageSourceOf } from '~/types/image';
import {
  MIN_RESIZED_HEIGHT,
  MIN_RESIZED_WIDTH,
  resizeRect,
  type PlacedRect,
  type ResizeDirection,
} from '~/utils/overlay-geometry';
import { CheckMark, SourceBadge } from './ui';
import { ResizeHandles } from './ResizeHandles';
import {
  ArrowLeftRightIcon,
  CheckIcon,
  DownloadIcon,
  EyeIcon,
  ImageIcon,
  LanguagesIcon,
  MoreVerticalIcon,
  PenLineIcon,
  PencilIcon,
} from './icons';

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
  /** Natural-px size + offset commit on resize-drag end (panel thumbnails). */
  onResizeRegion?: (candidateId: string, regionId: string, width: number, height: number, offsetX: number, offsetY: number) => void;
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

interface ThumbResize {
  regionId: string;
  direction: ResizeDirection;
  startX: number;
  startY: number;
  startRect: PlacedRect;
  rect: PlacedRect;
  baseOffsetX: number;
  baseOffsetY: number;
  moved: boolean;
}

export function ImagePreview(p: Props) {
  const c = p.candidate;
  const [imgError, setImgError] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const [contentBox, setContentBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [drag, setDrag] = useState<ThumbDrag | null>(null);
  const [thumbResize, setThumbResize] = useState<ThumbResize | null>(null);
  const justDragged = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLSpanElement>(null);

  // Overflow menu: fixed-positioned (the card's overflow-hidden would clip
  // an absolutely positioned menu wider than the card). Position is computed
  // from the trigger rect on open, clamped to the viewport, opening upward.
  const [menuPos, setMenuPos] = useState<{ bottom: number; left: number } | null>(null);
  const openMenu = () => {
    const el = menuRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const w = 176; // w-44
      setMenuPos({
        bottom: window.innerHeight - r.top + 8,
        left: Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)),
      });
    }
    setMenuOpen(true);
  };

  // Close on outside pointer-down (composedPath crosses the shadow
  // boundary, unlike retargeted e.target), Escape, or scroll/resize (the
  // fixed menu would otherwise detach from its trigger).
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const el = menuRef.current;
      if (el && !(e.composedPath() as EventTarget[]).includes(el)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    const onScrollOrResize = () => setMenuOpen(false);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [menuOpen]);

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
  const busyNow = c.status === 'processing' || c.status === 'extracting' || c.status === 'queued';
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
                  const resizing = thumbResize?.regionId === r.id ? thumbResize : null;
                  const dispLeft = resizing ? resizing.rect.x : x + (dragging ? drag.dx : 0);
                  const dispTop = resizing ? resizing.rect.y : y + (dragging ? drag.dy : 0);
                  const dispW = resizing ? resizing.rect.width : layout.width;
                  const dispH = resizing ? resizing.rect.height : layout.height;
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
                        ...cssTextToStyle(cssForRegion(r, layout.direction, sx, sy, layout.fontSize, Math.max(2, dispW), Math.max(2, dispH), dispLeft, dispTop)),
                        background: selected ? 'rgba(167,139,250,0.14)' : 'transparent',
                        outline: selected ? '2px solid #8b5cf6' : undefined,
                        outlineOffset: selected ? 1 : undefined,
                        cursor: dragging ? 'grabbing' : 'grab',
                        touchAction: 'none',
                        pointerEvents: 'auto',
                      }}
                    >
                      {r.text}
                      {selected && (
                        <ResizeHandles
                          size="sm"
                          onHandlePointerDown={(direction, e) => {
                            if (e.pointerType === 'mouse' && e.button !== 0) return;
                            p.onSelectRegion?.(c.id, r.id);
                            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                            const rect = { x, y, width: layout.width, height: layout.height };
                            setThumbResize({
                              regionId: r.id,
                              direction,
                              startX: e.clientX,
                              startY: e.clientY,
                              startRect: rect,
                              rect: { ...rect },
                              baseOffsetX: r.offsetX ?? 0,
                              baseOffsetY: r.offsetY ?? 0,
                              moved: false,
                            });
                          }}
                          onHandlePointerMove={(e) => {
                            if (!thumbResize || thumbResize.regionId !== r.id) return;
                            const dx = e.clientX - thumbResize.startX;
                            const dy = e.clientY - thumbResize.startY;
                            setThumbResize({
                              ...thumbResize,
                              rect: resizeRect(
                                thumbResize.startRect,
                                thumbResize.direction,
                                dx,
                                dy,
                                MIN_RESIZED_WIDTH * sx,
                                MIN_RESIZED_HEIGHT * sy,
                              ),
                              moved: thumbResize.moved || Math.hypot(dx, dy) > 3,
                            });
                          }}
                          onHandlePointerUp={() => {
                            if (!thumbResize || thumbResize.regionId !== r.id) return;
                            if (thumbResize.moved) {
                              justDragged.current = true;
                              p.onResizeRegion?.(
                                c.id,
                                r.id,
                                Math.max(MIN_RESIZED_WIDTH, Math.round(thumbResize.rect.width / sx)),
                                Math.max(MIN_RESIZED_HEIGHT, Math.round(thumbResize.rect.height / sy)),
                                Math.round(thumbResize.baseOffsetX + (thumbResize.rect.x - thumbResize.startRect.x) / sx),
                                Math.round(thumbResize.baseOffsetY + (thumbResize.rect.y - thumbResize.startRect.y) / sy),
                              );
                            }
                            setThumbResize(null);
                          }}
                          onHandlePointerCancel={() => setThumbResize(null)}
                        />
                      )}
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
      <SourceBadge
        source={imageSourceOf(c)}
        className="pointer-events-none absolute right-1.5 top-1.5 z-10"
      />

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

      {/* Compact action toolbar: one primary action, everything else in the
          overflow menu (fixed-positioned above the trigger; see openMenu). */}
      <div className="flex items-center gap-1 px-1 py-1">
        {busyNow ? (
          <button
            type="button"
            disabled
            className="inline-flex items-center gap-1 rounded-md bg-koma-sand px-1.5 py-1 text-[10px] font-medium text-koma-muted"
            title="Translation in progress"
          >
            <span className="koma-spinner" style={{ width: 10, height: 10 }} aria-hidden="true" />
            Working…
          </button>
        ) : done ? (
          <button
            type="button"
            onClick={() => p.onView(c.id)}
            className="inline-flex items-center gap-1 rounded-md bg-koma-sand px-1.5 py-1 text-[10px] font-medium text-koma-ink hover:bg-koma-border cursor-pointer"
            title="Open the cleaned image with translated CSS overlays"
          >
            <EyeIcon size={12} />
            View
          </button>
        ) : !failed ? (
          <button
            type="button"
            onClick={() => p.onRetryTranslate(c.id)}
            className="inline-flex items-center gap-1 rounded-md bg-koma-accent-dark px-1.5 py-1 text-[10px] font-semibold text-white hover:brightness-110 cursor-pointer"
            title="Translate this image only"
          >
            <LanguagesIcon size={12} />
            Translate
          </button>
        ) : null}
        <span className="ml-auto flex items-center gap-1">
          <span className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => (menuOpen ? setMenuOpen(false) : openMenu())}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={`More actions for image ${p.index + 1}${done ? (c.showingOriginal ? ', showing original' : ', showing translated') : ''}`}
              title="More actions"
              className="relative flex h-6 w-6 items-center justify-center rounded-md text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink cursor-pointer"
            >
              <MoreVerticalIcon size={14} />
              {done && !c.showingOriginal && (
                <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-koma-accent" title="Showing translated" />
              )}
            </button>
            {menuOpen && (
              <div
                role="menu"
                aria-label={`Actions for image ${p.index + 1}`}
                style={menuPos ? { bottom: menuPos.bottom, left: menuPos.left } : { bottom: 8, left: 8 }}
                className="fixed z-[2147483647] w-44 rounded-lg border border-koma-border bg-koma-panel p-1 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
              >
                {done && (
                  <>
                    <div className="flex items-center gap-1.5 px-2 pb-0.5 pt-1.5 text-[9px] font-semibold uppercase tracking-wide text-koma-muted">
                      <ArrowLeftRightIcon size={10} />
                      Display
                    </div>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={c.showingOriginal}
                      onClick={() => { setMenuOpen(false); p.onToggleDisplay(c.id, true); }}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] cursor-pointer ${c.showingOriginal ? 'bg-koma-sand-soft font-medium text-koma-ink' : 'text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink'}`}
                    >
                      <ImageIcon size={13} />
                      Original
                      {c.showingOriginal && <CheckIcon size={13} className="ml-auto text-koma-accent" />}
                    </button>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={!c.showingOriginal}
                      onClick={() => { setMenuOpen(false); p.onToggleDisplay(c.id, false); }}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] cursor-pointer ${!c.showingOriginal ? 'bg-koma-sand-soft font-medium text-koma-ink' : 'text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink'}`}
                    >
                      <LanguagesIcon size={13} />
                      Translated
                      {!c.showingOriginal && <CheckIcon size={13} className="ml-auto text-koma-accent" />}
                    </button>
                    <div className="my-1 border-t border-koma-border" role="separator" />
                  </>
                )}
                <div className="px-2 pb-0.5 pt-1.5 text-[9px] font-semibold uppercase tracking-wide text-koma-muted">
                  Actions
                </div>
                {done && c.regions?.length ? (
                  <button
                    type="button"
                    role="menuitem"
                    aria-current={p.editingRegions || undefined}
                    onClick={() => { setMenuOpen(false); p.onEditRegions(c.id); }}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] cursor-pointer ${p.editingRegions ? 'bg-koma-sand-soft font-medium text-koma-ink' : 'text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink'}`}
                    title="Edit translated text"
                  >
                    <PencilIcon size={13} />
                    Edit
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); p.onMarkRegion(c.id); }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink cursor-pointer"
                  title="Mark a region (manual fallback for text that automatic OCR missed)"
                >
                  <PenLineIcon size={13} />
                  Mark
                </button>
                {done && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMenuOpen(false); p.onView(c.id); }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink cursor-pointer"
                    title="Open the cleaned image with translated CSS overlays"
                  >
                    <EyeIcon size={13} />
                    View
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); p.onDownload(c.id); }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] text-koma-muted hover:bg-koma-sand-soft hover:text-koma-ink cursor-pointer"
                  title="Download original image"
                >
                  <DownloadIcon size={13} />
                  Download
                </button>
              </div>
            )}
          </span>
        </span>
      </div>
    </div>
  );
}