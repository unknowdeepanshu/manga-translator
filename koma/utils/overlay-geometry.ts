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
