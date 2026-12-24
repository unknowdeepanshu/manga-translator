import type { PointerEvent as ReactPointerEvent } from 'react';
import type { ResizeDirection } from '~/utils/overlay-geometry';

/**
 * Eight mouse resize handles (corners + edges) shown only for the selected
 * region, on both React overlay surfaces (large preview, panel thumbnail).
 * Purely presentational: pointer math/state lives in the parent, which
 * receives the direction + event via the callbacks below. Handles stop
 * propagation so a resize drag never starts a move drag or a click-edit.
 * Transforms anchor handles just inside the box edges so the region's
 * overflow:hidden never clips them. The on-page DOM overlay
 * (translated-display.ts) mirrors these exact positions/styles.
 */
const HANDLES: {
  direction: ResizeDirection;
  label: string;
  cursor: string;
  style: { left: string; top: string; transform: string };
}[] = [
  { direction: 'nw', label: 'top-left corner', cursor: 'cursor-nwse-resize', style: { left: '0%', top: '0%', transform: 'translate(0, 0)' } },
  { direction: 'n', label: 'top edge', cursor: 'cursor-ns-resize', style: { left: '50%', top: '0%', transform: 'translate(-50%, 0)' } },
  { direction: 'ne', label: 'top-right corner', cursor: 'cursor-nesw-resize', style: { left: '100%', top: '0%', transform: 'translate(-100%, 0)' } },
  { direction: 'e', label: 'right edge', cursor: 'cursor-ew-resize', style: { left: '100%', top: '50%', transform: 'translate(-100%, -50%)' } },
  { direction: 'se', label: 'bottom-right corner', cursor: 'cursor-nwse-resize', style: { left: '100%', top: '100%', transform: 'translate(-100%, -100%)' } },
  { direction: 's', label: 'bottom edge', cursor: 'cursor-ns-resize', style: { left: '50%', top: '100%', transform: 'translate(-50%, -100%)' } },
  { direction: 'sw', label: 'bottom-left corner', cursor: 'cursor-nesw-resize', style: { left: '0%', top: '100%', transform: 'translate(0, -100%)' } },
  { direction: 'w', label: 'left edge', cursor: 'cursor-ew-resize', style: { left: '0%', top: '50%', transform: 'translate(0, -50%)' } },
];

interface Props {
  /** 'md' for the large preview, 'sm' for panel thumbnails. */
  size?: 'md' | 'sm';
  onHandlePointerDown: (direction: ResizeDirection, e: ReactPointerEvent) => void;
  onHandlePointerMove: (e: ReactPointerEvent) => void;
  onHandlePointerUp: (e: ReactPointerEvent) => void;
  onHandlePointerCancel: (e: ReactPointerEvent) => void;
}

export function ResizeHandles({ size = 'md', onHandlePointerDown, onHandlePointerMove, onHandlePointerUp, onHandlePointerCancel }: Props) {
  const box = size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3';
  return (
    <>
      {HANDLES.map((h) => (
        <span
          key={h.direction}
          role="button"
          tabIndex={-1}
          aria-label={`Resize text region (${h.label})`}
          title="Drag to resize"
          data-koma-resize-handle={h.direction}
          className={`absolute z-10 box-border rounded-[2px] border-2 border-koma-accent-dark bg-white shadow-sm ${box} ${h.cursor}`}
          style={{ ...h.style, touchAction: 'none' }}
          onPointerDown={(e) => {
            e.stopPropagation();
            onHandlePointerDown(h.direction, e);
          }}
          onPointerMove={(e) => {
            e.stopPropagation();
            onHandlePointerMove(e);
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
            onHandlePointerUp(e);
          }}
          onPointerCancel={(e) => {
            e.stopPropagation();
            onHandlePointerCancel(e);
          }}
          onClick={(e) => e.stopPropagation()}
        />
      ))}
    </>
  );
}
