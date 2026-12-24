/**
 * Coordinate-only rectangle geometry for translated-region overlays.
 *
 * This used to measure DOM elements with getBoundingClientRect() before they
 * were attached (always 0x0) — and the caller even passed `null as any` as
 * the "current" element, which crashed on the second region. Overlap is now
 * pure arithmetic on the CSS-pixel positions we are about to lay out, so it
 * works before insertion and can be unit-tested without a DOM.
 */

export interface PlacedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function rectsOverlap(a: PlacedRect, b: PlacedRect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/**
 * Shift a rect straight down (by the colliding rect's bottom + a 4px gap)
 * until it no longer overlaps any already-placed rect. X never changes, so
 * reading order / bubble alignment is preserved. Each shift moves past at
 * least one placed rect, so this always terminates.
 */
export function adjustForOverlap(
  placed: readonly PlacedRect[],
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number } {
  let cy = y;
  // At most one shift per placed rect is ever needed; the bound also guards
  // against pathological inputs (NaN etc. simply fall through unchanged).
  for (let i = 0; i <= placed.length; i++) {
    const hit = placed.find((p) =>
      rectsOverlap({ x, y: cy, width, height }, p),
    );
    if (!hit) break;
    cy = hit.y + hit.height + 4;
  }
  return { x, y: cy };
}

/** Minimum user-resized region size, in natural-image pixels. */
export const MIN_RESIZED_WIDTH = 20;
export const MIN_RESIZED_HEIGHT = 16;

export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/**
 * Resize `start` by a pointer delta (in the same display-pixel space as
 * `start`) for the given handle direction. Corners move both edges, side
 * handles move only their own edge. West/north moves the origin so the
 * opposite edge stays fixed. Dimensions being adjusted are clamped to the
 * minima (callers pass display-space minima: naturalMin * scale), so a
 * drag can never produce zero/negative sizes; unadjusted dimensions are
 * left exactly as they started.
 */
export function resizeRect(
  start: PlacedRect,
  direction: ResizeDirection,
  dx: number,
  dy: number,
  minWidth: number,
  minHeight: number,
): PlacedRect {
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;
  const movesWest = direction.includes('w');
  const movesEast = direction.includes('e');
  const movesNorth = direction.includes('n');
  const movesSouth = direction.includes('s');
  if (movesEast) right += dx;
  if (movesWest) left += dx;
  if (movesSouth) bottom += dy;
  if (movesNorth) top += dy;
  if (movesEast || movesWest) {
    const minW = Math.max(1, minWidth);
    if (right - left < minW) {
      if (movesWest && !movesEast) left = right - minW;
      else right = left + minW;
    }
  }
  if (movesNorth || movesSouth) {
    const minH = Math.max(1, minHeight);
    if (bottom - top < minH) {
      if (movesNorth && !movesSouth) top = bottom - minH;
      else bottom = top + minH;
    }
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}
