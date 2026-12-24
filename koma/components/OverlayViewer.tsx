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
import { KButton, SourceBadge } from './ui';
import { ResizeHandles } from './ResizeHandles';

/** Converts a cssForRegion() declaration string into a React style object. */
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
  selectedRegionId?: string;
  onClose: () => void;
  onEditRegion: (regionId: string) => void;
  onSelectRegion?: (regionId: string) => void;
  /** Natural-image-pixel offsets, committed once at drag end. */
  onMoveRegion?: (regionId: string, offsetX: number, offsetY: number) => void;
  /** Natural-image-pixel box size + position offset, committed once at resize-drag end. */
  onResizeRegion?: (regionId: string, width: number, height: number, offsetX: number, offsetY: number) => void;
}

interface ResizeDrag {
  regionId: string;
  direction: ResizeDirection;
  startX: number;
  startY: number;
  /** Display-space rect at drag start (position includes overlap adjustment). */
  startRect: PlacedRect;
  rect: PlacedRect;
  baseOffsetX: number;
  baseOffsetY: number;
  moved: boolean;
}

interface DragState {
  regionId: string;
  startX: number;
  startY: number;
  baseOffsetX: number;
  baseOffsetY: number;
  dx: number;
  dy: number;
  moved: boolean;
}

/**
 * Large preview used for screenshot/mark candidates and for inspecting a
 * translated page. The cleaned image and the CSS overlay are composed here
 * exactly as on the page, using natural-image pixel coordinates.
 */
export function OverlayViewer({ candidate, selectedRegionId, onClose, onEditRegion, onSelectRegion, onMoveRegion, onResizeRegion }: Props) {
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [isClosing, setIsClosing] = useState(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [resizeDrag, setResizeDrag] = useState<ResizeDrag | null>(null);
  const justDragged = useRef(false);

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Escape key closes the modal, with guard against double-fires.
  useEffect(() => {
    let escTimeout: NodeJS.Timeout;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Debounce: ignore if we already scheduled a close in this cycle.
      if (isClosing) return;
      setIsClosing(true);
      onClose();
      clearTimeout(escTimeout);
      escTimeout = setTimeout(() => setIsClosing(false), 200);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearTimeout(escTimeout);
    };
  }, [onClose, isClosing]);

  const naturalW = candidate.naturalWidth || candidate.width || 1;
  const naturalH = candidate.naturalHeight || candidate.height || 1;
  const maxW = Math.max(240, viewport.width * 0.86);
  const maxH = Math.max(240, viewport.height * 0.78);
  const scale = Math.min(maxW / naturalW, maxH / naturalH, 2.5);
  const displayW = Math.max(1, naturalW * scale);
  const displayH = Math.max(1, naturalH * scale);
  const src = candidate.translatedUrl || candidate.src;
  const regions = candidate.regions ?? [];

  // Same placements as the page overlay (shared layout + overlap adjustment).
  const placements = regionPlacements(regions, scale, scale, naturalW, naturalH)
    .map((pl) => ({ r: pl.region, layout: pl.layout, x: pl.x, y: pl.y }));

  const onRegionDown = (e: React.PointerEvent, regionId: string, baseOffsetX: number, baseOffsetY: number) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    onSelectRegion?.(regionId);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ regionId, startX: e.clientX, startY: e.clientY, baseOffsetX, baseOffsetY, dx: 0, dy: 0, moved: false });
  };
  const onRegionMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    setDrag({ ...drag, dx, dy, moved: drag.moved || Math.hypot(dx, dy) > 3 });
  };
  const onRegionUp = (e: React.PointerEvent) => {
    if (!drag) return;
    if (drag.moved) {
      justDragged.current = true;
      // Display px -> natural-image px via the uniform scale: the stored
      // offset is image-relative and survives resizing/zoom/DPR.
      onMoveRegion?.(
        drag.regionId,
        Math.round(drag.baseOffsetX + drag.dx / scale),
        Math.round(drag.baseOffsetY + drag.dy / scale),
      );
    }
    void e;
    setDrag(null);
  };

  // 8-handle resize: preview rect updates live (display px via resizeRect);
  // on release, commit natural-px size + offset delta (west/north drags move
  // the box origin, so the offset changes too). Pointer capture on the
  // handle keeps move/up flowing outside the element; up/cancel clear state.
  const onResizeHandleDown = (e: React.PointerEvent, regionId: string, direction: ResizeDirection) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const pl = placements.find((p) => p.r.id === regionId);
    if (!pl) return;
    onSelectRegion?.(regionId);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const rect = { x: pl.x, y: pl.y, width: pl.layout.width, height: pl.layout.height };
    setResizeDrag({
      regionId,
      direction,
      startX: e.clientX,
      startY: e.clientY,
      startRect: rect,
      rect: { ...rect },
      baseOffsetX: pl.r.offsetX ?? 0,
      baseOffsetY: pl.r.offsetY ?? 0,
      moved: false,
    });
  };
  const onResizeHandleMove = (e: React.PointerEvent) => {
    if (!resizeDrag) return;
    const dx = e.clientX - resizeDrag.startX;
    const dy = e.clientY - resizeDrag.startY;
    setResizeDrag({
      ...resizeDrag,
      rect: resizeRect(
        resizeDrag.startRect,
        resizeDrag.direction,
        dx,
        dy,
        MIN_RESIZED_WIDTH * scale,
        MIN_RESIZED_HEIGHT * scale,
      ),
      moved: resizeDrag.moved || Math.hypot(dx, dy) > 3,
    });
  };
  const onResizeHandleUp = () => {
    if (!resizeDrag) return;
    if (resizeDrag.moved) {
      justDragged.current = true;
      onResizeRegion?.(
        resizeDrag.regionId,
        Math.max(MIN_RESIZED_WIDTH, Math.round(resizeDrag.rect.width / scale)),
        Math.max(MIN_RESIZED_HEIGHT, Math.round(resizeDrag.rect.height / scale)),
        Math.round(resizeDrag.baseOffsetX + (resizeDrag.rect.x - resizeDrag.startRect.x) / scale),
        Math.round(resizeDrag.baseOffsetY + (resizeDrag.rect.y - resizeDrag.startRect.y) / scale),
      );
    }
    setResizeDrag(null);
  };
  const onResizeHandleCancel = () => setResizeDrag(null);

  return (
    <div
      className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-label="Translated overlay preview"
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="flex max-h-full max-w-full flex-col gap-2">
        <div className="flex items-center justify-between rounded-xl bg-koma-panel px-3 py-1.5 text-[12px] shadow-lg">
          <span className="font-semibold">Translated overlay preview</span>
          <span className="ml-3 text-[11px] text-koma-muted">
            {Math.round(naturalW)}×{Math.round(naturalH)} · {regions.length} region{regions.length === 1 ? '' : 's'}
          </span>
          <SourceBadge source={imageSourceOf(candidate)} variant="inline" className="ml-2" />
          <KButton variant="ghost" className="ml-3" onClick={onClose}>Close</KButton>
        </div>

        <div
          className="relative overflow-hidden rounded-lg bg-black shadow-2xl"
          style={{ width: displayW, height: displayH }}
        >
          {src ? (
            <img
              src={src}
              alt="Translated page"
              draggable={false}
              className="absolute inset-0 h-full w-full select-none"
              style={{ objectFit: 'fill' }}
            />
          ) : null}
          {placements.map(({ r, layout, x, y }) => {
            const dragging = drag?.regionId === r.id && drag.moved;
            const dx = dragging ? drag.dx : 0;
            const dy = dragging ? drag.dy : 0;
            const selected = selectedRegionId === r.id;
            const resizing = resizeDrag?.regionId === r.id ? resizeDrag : null;
            const dispLeft = resizing ? resizing.rect.x : x + dx;
            const dispTop = resizing ? resizing.rect.y : y + dy;
            const dispW = resizing ? resizing.rect.width : layout.width;
            const dispH = resizing ? resizing.rect.height : layout.height;
            return (
              <button
                key={r.id}
                type="button"
                title={r.originalText ? `Original: ${r.originalText}` : 'Click to edit, drag to move'}
                onPointerDown={(e) => onRegionDown(e, r.id, r.offsetX ?? 0, r.offsetY ?? 0)}
                onPointerMove={onRegionMove}
                onPointerUp={onRegionUp}
                onPointerCancel={onRegionUp}
                onClick={() => {
                  if (justDragged.current) { justDragged.current = false; return; }
                  onEditRegion(r.id);
                }}
                className="text-left"
                data-koma-region-id={r.id}
                style={{
                  ...cssTextToStyle(cssForRegion(
                    r, layout.direction, scale, scale,
                    layout.fontSize, Math.max(2, dispW), Math.max(2, dispH),
                    dispLeft, dispTop,
                  )),
                  background: selected ? 'rgba(167,139,250,0.14)' : 'transparent',
                  border: 0,
                  outline: selected ? '2px solid #8b5cf6' : undefined,
                  outlineOffset: selected ? 1 : undefined,
                  cursor: dragging ? 'grabbing' : 'grab',
                  touchAction: 'none',
                }}
              >
                {r.text}
                {selected && (
                  <ResizeHandles
                    onHandlePointerDown={(dir, e) => onResizeHandleDown(e, r.id, dir)}
                    onHandlePointerMove={onResizeHandleMove}
                    onHandlePointerUp={onResizeHandleUp}
                    onHandlePointerCancel={onResizeHandleCancel}
                  />
                )}
              </button>
            );
          })}
        </div>
        <p className="text-center text-[11px] text-white/80">
          Click a region to edit it in the Text Editor, drag it to move it, or drag its edges or corners to resize it. Edits update the overlay without reprocessing the image.
        </p>
      </div>
    </div>
  );
}
