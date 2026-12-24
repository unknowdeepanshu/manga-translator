import { imageStore, type CandidateRecord } from "~/stores/image-store";
import { editorStore } from "~/stores/editor-store";
import type { TextRegion } from "~/types/image";
import {
  adjustForOverlap,
  resizeRect,
  MIN_RESIZED_HEIGHT,
  MIN_RESIZED_WIDTH,
  type PlacedRect,
  type ResizeDirection,
} from "~/utils/overlay-geometry";

export { adjustForOverlap, rectsOverlap } from "~/utils/overlay-geometry";

/**
 * Website replacement rendering. The original element is never removed or
 * source-swapped: an extension-owned replacement layer (an <img> for img
 * candidates, a background div for background candidates) is shown inside
 * the existing wrapper, and the original is hidden with
 * `visibility:hidden` (layout preserved — no display:none, no reflow) only
 * after the replacement has loaded. Restoring removes the layer and puts
 * back the original inline visibility exactly. <canvas> candidates keep
 * the pre-existing proxy-img approach. If a replacement fails to load, the
 * original simply stays visible.
 */
const WRAPPER = "data-koma-wrapper";
const OVERLAY = "data-koma-overlay";
const REPLACEMENT = "data-koma-replacement";
const REPLACEMENT_DIV = "data-koma-replacement-div";
const ORIG_VISIBILITY = "data-koma-orig-visibility";

export const EDIT_REGION_EVENT = "koma:edit-region";
/** Fired on region pointerdown: selects the region without opening the editor. */
export const SELECT_REGION_EVENT = "koma:select-region";
/** Fired on drag end with natural-image-pixel offsets (image-relative, so
 *  positions survive display scaling, browser zoom and DPR changes). */
export const MOVE_REGION_EVENT = "koma:move-region";
/** Fired on resize-handle drag end with natural-image-pixel size + offsets. */
export const RESIZE_REGION_EVENT = "koma:resize-region";

export interface EditRegionEventDetail {
  candidateId: string;
  regionId: string;
}

export interface MoveRegionEventDetail extends EditRegionEventDetail {
  offsetX: number;
  offsetY: number;
}

export interface ResizeRegionEventDetail extends EditRegionEventDetail {
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Page-overlay resize handles: the DOM counterpart of ResizeHandles.tsx
 * (same 8 inside-anchored handles, cursors and styling; inline styles
 * because page overlays live outside the shadow stylesheet). Geometry
 * comes from the shared resizeRect(); the box is restyled live during the
 * drag and the natural-px size+offset is committed once on pointerup via
 * RESIZE_REGION_EVENT (window listeners removed on up/cancel).
 */
const RESIZE_HANDLE_DEFS: {
  direction: ResizeDirection;
  label: string;
  cursor: string;
  left: string;
  top: string;
  transform: string;
}[] = [
  { direction: 'nw', label: 'top-left corner', cursor: 'nwse-resize', left: '0%', top: '0%', transform: 'translate(0, 0)' },
  { direction: 'n', label: 'top edge', cursor: 'ns-resize', left: '50%', top: '0%', transform: 'translate(-50%, 0)' },
  { direction: 'ne', label: 'top-right corner', cursor: 'nesw-resize', left: '100%', top: '0%', transform: 'translate(-100%, 0)' },
  { direction: 'e', label: 'right edge', cursor: 'ew-resize', left: '100%', top: '50%', transform: 'translate(-100%, -50%)' },
  { direction: 'se', label: 'bottom-right corner', cursor: 'nwse-resize', left: '100%', top: '100%', transform: 'translate(-100%, -100%)' },
  { direction: 's', label: 'bottom edge', cursor: 'ns-resize', left: '50%', top: '100%', transform: 'translate(-50%, -100%)' },
  { direction: 'sw', label: 'bottom-left corner', cursor: 'nesw-resize', left: '0%', top: '100%', transform: 'translate(0, -100%)' },
  { direction: 'w', label: 'left edge', cursor: 'ew-resize', left: '0%', top: '50%', transform: 'translate(0, -50%)' },
];

function removeResizeHandles(d: HTMLElement) {
  d.querySelectorAll(":scope > [data-koma-resize-handle]").forEach((n) => n.remove());
  delete d.dataset.komaHandles;
}

function addResizeHandles(d: HTMLElement) {
  if (d.dataset.komaHandles === "1") return;
  const startRect: PlacedRect = {
    x: Number(d.dataset.komaX ?? 0),
    y: Number(d.dataset.komaY ?? 0),
    width: Number(d.dataset.komaWidth ?? 0),
    height: Number(d.dataset.komaHeight ?? 0),
  };
  if (!(startRect.width > 0) || !(startRect.height > 0)) return;
  const scaleX = Number(d.dataset.komaScaleX ?? 1) || 1;
  const scaleY = Number(d.dataset.komaScaleY ?? 1) || 1;
  const baseOffsetX = Number(d.dataset.komaOffsetX ?? 0) || 0;
  const baseOffsetY = Number(d.dataset.komaOffsetY ?? 0) || 0;
  const candidateId = d.dataset.komaCandidateId ?? "";
  const regionId = d.dataset.komaRegionId ?? "";
  d.dataset.komaHandles = "1";
  for (const def of RESIZE_HANDLE_DEFS) {
    const h = document.createElement("span");
    h.dataset.komaResizeHandle = def.direction;
    h.setAttribute("role", "button");
    h.title = "Drag to resize";
    h.setAttribute("aria-label", `Resize text region (${def.label})`);
    h.style.cssText =
      `position:absolute;z-index:10;box-sizing:border-box;width:12px;height:12px;` +
      `border:2px solid #8b5cf6;border-radius:2px;background:#fff;` +
      `box-shadow:0 1px 3px rgba(0,0,0,0.35);cursor:${def.cursor};touch-action:none;` +
      `left:${def.left};top:${def.top};transform:${def.transform};pointer-events:auto;`;
    let active = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let rect: PlacedRect = startRect;
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
    const onMove = (e: PointerEvent) => {
      if (!active) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) <= 3) return;
      moved = true;
      rect = resizeRect(
        startRect,
        def.direction,
        dx,
        dy,
        MIN_RESIZED_WIDTH * scaleX,
        MIN_RESIZED_HEIGHT * scaleY,
      );
      d.style.left = `${rect.x}px`;
      d.style.top = `${rect.y}px`;
      d.style.width = `${rect.width}px`;
      d.style.height = `${rect.height}px`;
      d.style.cursor = def.cursor;
    };
    const onUp = () => {
      if (!active) return;
      active = false;
      cleanup();
      if (moved) {
        window.dispatchEvent(
          new CustomEvent<ResizeRegionEventDetail>(RESIZE_REGION_EVENT, {
            detail: {
              candidateId,
              regionId,
              width: Math.max(MIN_RESIZED_WIDTH, Math.round(rect.width / scaleX)),
              height: Math.max(MIN_RESIZED_HEIGHT, Math.round(rect.height / scaleY)),
              offsetX: Math.round(baseOffsetX + (rect.x - startRect.x) / scaleX),
              offsetY: Math.round(baseOffsetY + (rect.y - startRect.y) / scaleY),
            },
          }),
        );
      }
    };
    const onCancel = () => {
      if (!active) return;
      active = false;
      cleanup();
      // No commit on cancel: restore the pre-drag box exactly.
      d.style.left = `${startRect.x}px`;
      d.style.top = `${startRect.y}px`;
      d.style.width = `${startRect.width}px`;
      d.style.height = `${startRect.height}px`;
    };
    h.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      active = true;
      moved = false;
      rect = startRect;
      startX = e.clientX;
      startY = e.clientY;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });
    h.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
    });
    d.appendChild(h);
  }
}

/**
 * Mark the selected region in every live page overlay without re-rendering
 * (re-rendering would destroy the element mid-drag), and show/hide its
 * resize handles. React surfaces get their selection border from props.
 */
export function highlightSelectedRegion(candidateId?: string, regionId?: string) {
  document
    .querySelectorAll<HTMLElement>(`[${OVERLAY}="1"] [data-koma-region-id]`)
    .forEach((el) => {
      const selected =
        el.dataset.komaCandidateId === candidateId && el.dataset.komaRegionId === regionId;
      el.style.outline = selected ? "2px solid #8b5cf6" : "";
      el.style.outlineOffset = selected ? "1px" : "";
      el.style.background = selected ? "rgba(167,139,250,0.14)" : "";
      if (selected) addResizeHandles(el);
      else removeResizeHandles(el);
    });
}

function hideOriginal(img: HTMLImageElement) {
  if (img.getAttribute(ORIG_VISIBILITY) === null)
    img.setAttribute(ORIG_VISIBILITY, img.style.visibility ?? "");
  img.style.visibility = "hidden"; // layout preserved (unlike display:none)
}

function restoreOriginal(img: HTMLImageElement) {
  const saved = img.getAttribute(ORIG_VISIBILITY);
  if (saved !== null) {
    img.style.visibility = saved;
    img.removeAttribute(ORIG_VISIBILITY);
  }
}

function removeImgReplacements(img: HTMLImageElement) {
  img.parentElement
    ?.querySelectorAll(`[${REPLACEMENT}="1"]`)
    .forEach((n) => n.remove());
  restoreOriginal(img);
}

/** Show the cleaned image in a replacement layer over an <img> original.
 *  `onReady` (render overlays) fires only once the layer has loaded and
 *  the original is hidden; on failure the layer is dropped and the
 *  original stays visible. */
function ensureImgReplacement(c: CandidateRecord, translatedUrl: string, onReady: () => void) {
  const img = c.element as HTMLImageElement;
  const wrap = wrapImage(img);
  let rep = wrap.querySelector<HTMLImageElement>(`[${REPLACEMENT}="1"]`);
  if (!rep) {
    rep = document.createElement("img");
    rep.setAttribute(REPLACEMENT, "1");
    rep.alt = "";
    rep.draggable = false;
    rep.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;object-fit:fill;pointer-events:none;";
    wrap.appendChild(rep);
  }
  const ready = () => {
    if (rep.dataset.komaSrc !== translatedUrl || !img.isConnected) return;
    hideOriginal(img);
    onReady();
  };
  if (rep.dataset.komaSrc === translatedUrl && rep.complete && rep.naturalWidth > 0) {
    ready();
    return;
  }
  rep.dataset.komaSrc = translatedUrl;
  rep.onload = ready;
  rep.onerror = () => {
    if (rep.dataset.komaSrc === translatedUrl) {
      rep.remove();
      restoreOriginal(img);
      console.warn("[koma] cleaned image failed to load; original kept visible");
    }
  };
  rep.src = translatedUrl;
  if (rep.complete && rep.naturalWidth > 0) ready();
}

function removeBgReplacements(el: HTMLElement) {
  el.querySelectorAll(`:scope > [${REPLACEMENT_DIV}="1"]`).forEach((n) => n.remove());
}

/** Background-image candidates: cover the original background with a
 *  replacement layer div (original background untouched underneath). */
function ensureBgReplacement(el: HTMLElement, translatedUrl: string, onReady: () => void) {
  ensureBackgroundHost(el);
  let layer = el.querySelector<HTMLElement>(`:scope > [${REPLACEMENT_DIV}="1"]`);
  if (!layer) {
    layer = document.createElement("div");
    layer.setAttribute(REPLACEMENT_DIV, "1");
    const cs = window.getComputedStyle(el);
    layer.style.cssText =
      `position:absolute;inset:0;pointer-events:none;background-size:${cs.backgroundSize};` +
      `background-position:${cs.backgroundPosition};background-repeat:${cs.backgroundRepeat};`;
    el.appendChild(layer);
  }
  const target = layer;
  if (target.dataset.komaSrc === translatedUrl && target.style.backgroundImage) {
    onReady();
    return;
  }
  target.dataset.komaSrc = translatedUrl;
  const probe = new Image();
  probe.onload = () => {
    if (!el.isConnected || target.dataset.komaSrc !== translatedUrl) return;
    target.dataset.komaSrc = translatedUrl;
    target.style.backgroundImage = `url("${translatedUrl}")`;
    onReady();
  };
  probe.onerror = () => {
    target.remove();
    console.warn("[koma] cleaned background failed to load; original kept visible");
  };
  probe.src = translatedUrl;
}

/** Apply a translated image URL to the candidate and render overlays. */
export function applyTranslation(c: CandidateRecord, translatedUrl: string) {
  imageStore.patch(c.id, { translatedUrl, showingOriginal: false });
  if (c.kind === "screenshot" || !c.element || !c.element.isConnected) return; // no page element to replace
  const el = c.element;
  if (c.kind === "img") {
    ensureImgReplacement(c, translatedUrl, () => renderRegionOverlay(c));
    return;
  }
  if (c.kind === "background") {
    ensureBgReplacement(el, translatedUrl, () => renderRegionOverlay(c));
    return;
  }
  if (c.kind === "canvas") {
    let proxy = el.nextElementSibling as HTMLImageElement | null;
    if (!proxy || proxy.dataset.komaProxy !== "1") {
      proxy = document.createElement("img");
      proxy.dataset.komaProxy = "1";
      proxy.style.cssText = (el as HTMLElement).getAttribute("style") ?? "";
      proxy.style.width = `${el.clientWidth}px`;
      proxy.style.height = `${el.clientHeight}px`;
      el.after(proxy);
    }
    proxy.src = translatedUrl;
    (el as HTMLElement).style.display = "none";
  }
  renderRegionOverlay(c);
}

/** Switch between original and translated image display. */
export function setShowingOriginal(c: CandidateRecord, original: boolean) {
  imageStore.patch(c.id, { showingOriginal: original });
  if (c.kind === "screenshot" || !c.element || !c.element.isConnected) return; // preview toggle handled by UI state
  const el = c.element;
  if (c.kind === "img") {
    const img = el as HTMLImageElement;
    if (original) {
      removeImgReplacements(img);
    } else if (c.translatedUrl) {
      ensureImgReplacement(c, c.translatedUrl, () => renderRegionOverlay(c));
      return; // overlay renders once the replacement layer is ready
    }
  } else if (c.kind === "background") {
    if (original) {
      removeBgReplacements(el);
    } else if (c.translatedUrl) {
      ensureBgReplacement(el, c.translatedUrl, () => renderRegionOverlay(c));
      return;
    }
  } else if (c.kind === "canvas") {
    const proxy = el.nextElementSibling as HTMLImageElement | null;
    (el as HTMLElement).style.display = original ? "" : "none";
    if (proxy?.dataset.komaProxy === "1")
      proxy.style.display = original ? "none" : "";
  }
  renderRegionOverlay(c);
}

/** Determine writing mode direction based on target language. */
function getWritingModeDirection(
  region: TextRegion,
): "horizontal" | "vertical" {
  // Target language direction takes precedence over original OCR direction.
  // English and most Western languages use horizontal text.
  // CJK (Japanese/Chinese/Korean) can use vertical or horizontal.
  // If the region has explicit fontFamily hints for CJK, prefer horizontal
  // for translations unless the original was explicitly vertical layout.
  const cjkFontIndicators = [
    "serif",
    "cursive",
    "katakana",
    "hiragana",
    "zh",
    "ja",
    "ko",
  ];
  const fontLower = (region.fontFamily || "").toLowerCase();
  const isCjkFont = cjkFontIndicators.some((ind) => fontLower.includes(ind));

  // If the user set a CJK font family, respect the original direction.
  // Otherwise, for translated text into Western languages, use horizontal.
  if (isCjkFont && region.direction === "vertical") {
    return "vertical";
  }
  return "horizontal";
}

/** Calculate font size based on region and image dimensions. */
function calculateFontSize(
  region: TextRegion,
  scaleX: number,
  scaleY: number,
  naturalWidth: number,
  naturalHeight: number,
): number {
  // Base font size on the region's original font size, scaled by the
  // smaller dimension ratio, but with a sensible minimum and maximum.
  const scale = Math.min(scaleX, scaleY);
  const baseSize = Math.max(8, region.fontSize * Math.max(0.5, scale));

  // Adjust for image size: larger images can support larger text.
  const imageRatio = Math.sqrt((naturalWidth * naturalHeight) / 1_000_000);
  const sizeAdjustment = Math.min(1.5, 1 + (imageRatio - 1) * 0.2);

  const finalSize = baseSize * sizeAdjustment;
  return Math.min(48, Math.max(8, Math.round(finalSize)));
}

/** Calculate text width allowing for translation expansion. */
function calculateTextWidth(
  region: TextRegion,
  scaleX: number,
  translationLength: number,
  originalWidth: number,
): number {
  // Start with the original OCR box width scaled.
  let width = Math.max(originalWidth * scaleX, 30);

  // English translations expand ~1.5-2x compared to Japanese.
  // Apply expansion factor based on translation length.
  const expansionFactor = 1 + Math.min(0.8, translationLength * 0.08);
  width *= expansionFactor;

  // Cap at a reasonable maximum (e.g., 80% of the original box width,
  // or the full image width if the original box was very small).
  const maxWidth = Math.max(originalWidth * scaleX * 1.5, 200);
  width = Math.min(width, maxWidth);

  return Math.max(width, 20);
}

// Overlap adjustment lives in ~/utils/overlay-geometry (pure coordinates,
// no DOM measuring). It is re-exported above for existing callers/tests.

export interface RegionLayout {
  direction: "horizontal" | "vertical";
  fontSize: number;
  width: number;
  height: number;
  left: number;
  top: number;
}

/**
 * Single layout computation shared by the on-page overlay and the large
 * preview (OverlayViewer), so both render a region at identical geometry.
 * Overlap adjustment is applied by the caller via adjustForOverlap().
 */
export function layoutRegion(
  r: TextRegion,
  scaleX: number,
  scaleY: number,
  naturalWidth: number,
  naturalHeight: number,
): RegionLayout {
  const left = (r.x + (r.offsetX ?? 0)) * scaleX;
  const top = (r.y + (r.offsetY ?? 0)) * scaleY;
  const direction = getWritingModeDirection(r);
  const fontSize = calculateFontSize(r, scaleX, scaleY, naturalWidth, naturalHeight);
  // User-resized box (natural px) wins over auto layout when set.
  const width =
    r.resizedWidth != null && r.resizedWidth > 0
      ? Math.max(10, r.resizedWidth * scaleX)
      : calculateTextWidth(r, scaleX, r.text.length, r.width);
  const autoHeight =
    direction === "vertical"
      ? Math.max(r.height * scaleY, fontSize * 1.5)
      : Math.max(fontSize * 1.2, r.height * scaleY);
  const height =
    r.resizedHeight != null && r.resizedHeight > 0
      ? Math.max(10, r.resizedHeight * scaleY)
      : autoHeight;
  return { direction, fontSize, width, height, left, top };
}

export interface RegionPlacement {
  region: TextRegion;
  layout: RegionLayout;
  x: number;
  y: number;
}

/**
 * Placements for React surfaces (large preview, panel thumbnail), using the
 * same layout + overlap adjustment as the on-page overlay above.
 */
export function regionPlacements(
  regions: readonly TextRegion[],
  scaleX: number,
  scaleY: number,
  naturalWidth: number,
  naturalHeight: number,
): RegionPlacement[] {
  const placed: PlacedRect[] = [];
  return regions.flatMap((region) => {
    if (region.hidden || region.enabled === false || !region.text.trim()) return [];
    const layout = layoutRegion(region, scaleX, scaleY, naturalWidth, naturalHeight);
    const { x, y } = adjustForOverlap(placed, layout.left, layout.top, layout.width, layout.height);
    placed.push({ x, y, width: layout.width, height: layout.height });
    return [{ region, layout, x, y }];
  });
}

/** Renders editable backend text regions over a translated image. */
export function renderRegionOverlay(c: CandidateRecord) {
  if (!c.element || !c.element.isConnected || c.kind === "screenshot") return;
  removeOverlay(c);
  if (c.showingOriginal || !c.regions?.length) return;
  // Host is the <img> (or canvas proxy) for img/canvas candidates, and the
  // element itself for background-image candidates (its own box is the
  // positioning context, so layout/dimensions are preserved exactly).
  const hostEl: HTMLElement | null =
    c.kind === "background" ? c.element : imageForOverlay(c);
  if (!hostEl || !hostEl.isConnected) return;
  // Use displayed image dimensions for scaling; fall back to natural dimensions.
  const displayedWidth = hostEl.clientWidth || 1;
  const displayedHeight = hostEl.clientHeight || 1;
  const scaleX = displayedWidth / Math.max(1, c.naturalWidth);
  const scaleY = displayedHeight / Math.max(1, c.naturalHeight);
  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    scaleX <= 0 ||
    scaleY <= 0
  )
    return;

  const host =
    c.kind === "background"
      ? ensureBackgroundHost(hostEl)
      : wrapImage(hostEl as HTMLImageElement);
  const overlay = document.createElement("div");
  overlay.setAttribute(OVERLAY, "1");
  overlay.style.cssText =
    "position:absolute;inset:0;pointer-events:none;overflow:hidden;user-select:none;touch-action:manipulation;";
  const placed: PlacedRect[] = [];

  for (const r of c.regions) {
    if (r.hidden || r.enabled === false || !r.text.trim()) continue;

    // Shared layout (same computation as the large preview), then overlap
    // adjustment on those coords. (Previously this passed `null as any` as
    // the measuring element and ignored the adjusted result, always laying
    // regions out at the unadjusted left/top.)
    const layout = layoutRegion(r, scaleX, scaleY, c.naturalWidth ?? 1, c.naturalHeight ?? 1);
    const { direction, fontSize, width, height } = layout;
    const { x, y } = adjustForOverlap(placed, layout.left, layout.top, width, height);
    placed.push({ x, y, width, height });

    const d = document.createElement("div");
    d.textContent = r.text;
    d.title =
      r.originalText ?
        `Original: ${r.originalText}\nClick to edit, drag to move or resize`
      : "Click to edit, drag to move or resize";
    d.dataset.komaRegionId = r.id;
    d.dataset.komaCandidateId = c.id;
    // Record the final (post-overlap-adjustment) geometry for diagnostics
    // and any future hit-testing; the CSS below uses the same values.
    d.dataset.komaX = String(Math.round(x));
    d.dataset.komaY = String(Math.round(y));
    d.dataset.komaWidth = String(Math.round(width));
    d.dataset.komaHeight = String(Math.round(height));
    // Resize handles (added on selection) read their drag geometry/scale
    // back from these datasets, surviving selection changes without a
    // re-render destroying the element mid-drag.
    d.dataset.komaScaleX = String(scaleX);
    d.dataset.komaScaleY = String(scaleY);
    d.dataset.komaOffsetX = String(r.offsetX ?? 0);
    d.dataset.komaOffsetY = String(r.offsetY ?? 0);
    const sel = editorStore.state.selected;
    const isSelected = sel?.candidateId === c.id && sel?.regionId === r.id;
    d.style.cssText =
      cssForRegion(r, direction, scaleX, scaleY, fontSize, width, height, x, y) +
      (isSelected ? ";outline:2px solid #8b5cf6;outline-offset:1px;background:rgba(167,139,250,0.14)" : "");
    if (isSelected) addResizeHandles(d);

    // Drag to move: pointerdown selects, movement >3px drags. The element is
    // moved locally during the drag (no re-render, so capture is preserved);
    // the natural-pixel offset is committed once on pointerup. Display
    // deltas are divided by the image scale, so the stored offset is
    // image-relative and survives resizing/zoom/DPR.
    let dragMoved = false;
    d.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      // No preventDefault here: it would suppress the compatibility click
      // that opens the editor. Native drag/selection are already prevented
      // by draggable=false images, user-select:none and touch-action.
      event.stopPropagation();
      highlightSelectedRegion(c.id, r.id);
      window.dispatchEvent(
        new CustomEvent<EditRegionEventDetail>(SELECT_REGION_EVENT, {
          detail: { candidateId: c.id, regionId: r.id },
        }),
      );
      const startX = event.clientX;
      const startY = event.clientY;
      const baseOffsetX = r.offsetX ?? 0;
      const baseOffsetY = r.offsetY ?? 0;
      const onMove = (e: PointerEvent) => {
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!dragMoved && Math.hypot(dx, dy) <= 3) return;
        dragMoved = true;
        d.style.cursor = "grabbing";
        d.style.touchAction = "none";
        d.style.left = `${x + dx}px`;
        d.style.top = `${y + dy}px`;
      };
      const onUp = (e: PointerEvent) => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (!dragMoved) return;
        window.dispatchEvent(
          new CustomEvent<MoveRegionEventDetail>(MOVE_REGION_EVENT, {
            detail: {
              candidateId: c.id,
              regionId: r.id,
              offsetX: Math.round(baseOffsetX + (e.clientX - startX) / scaleX),
              offsetY: Math.round(baseOffsetY + (e.clientY - startY) / scaleY),
            },
          }),
        );
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });

    d.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (dragMoved) { dragMoved = false; return; } // the drag already handled it
      window.dispatchEvent(
        new CustomEvent<EditRegionEventDetail>(EDIT_REGION_EVENT, {
          detail: { candidateId: c.id, regionId: r.id },
        }),
      );
    });
    overlay.appendChild(d);
  }
  if (overlay.childElementCount) host.appendChild(overlay);
}

/** CSS applied to both page overlays and the panel preview. */
export function cssForRegion(
  r: TextRegion,
  direction: "horizontal" | "vertical",
  scaleX: number,
  scaleY: number,
  fontSize: number,
  width: number,
  height: number,
  left: number,
  top: number,
): string {
  const vertical = direction === "vertical";
  return [
    "position:absolute",
    "pointer-events:auto",
    "cursor:grab",
    "display:flex",
    vertical ? "flex-direction:column" : "flex-direction:row",
    "align-items:center",
    "justify-content:center",
    "text-align:" + (r.textAlign ?? "center"),
    "font-family:" + cssFontFamily(r.fontFamily),
    "font-weight:" + (r.fontWeight ?? 400),
    "font-style:" + (r.fontStyle ?? "normal"),
    "line-height:" + (r.lineHeight ?? 1.3),
    "color:" + (r.color || "#242321"),
    "padding:2px", // Increased from 1px for better readability
    "overflow:hidden",
    "word-break:break-word",
    "overflow-wrap:anywhere",
    "white-space:pre-wrap",
    "box-sizing:border-box",
    vertical ?
      "writing-mode:vertical-rl;text-orientation:upright"
    : "writing-mode:horizontal-tb",
    `left:${left}px`,
    `top:${top}px`,
    `width:${Math.max(2, width)}px`,
    `height:${Math.max(2, height)}px`,
    `font-size:${fontSize}px`,
    "user-select:none",
    "touch-action:manipulation",
  ].join(";");
}

export function cssFontFamily(fontFamily?: string): string {
  if (!fontFamily) return "inherit";
  // Backend values may already be a full stack ("Arial, sans-serif").
  if (fontFamily.includes(",")) return fontFamily;
  return `"${fontFamily}", sans-serif`;
}

function imageForOverlay(c: CandidateRecord): HTMLImageElement | null {
  if (c.kind === "img") {
    const img = c.element as HTMLImageElement;
    return img?.isConnected ? img : null;
  }
  if (c.kind === "canvas") {
    const proxy = c.element?.nextElementSibling as HTMLImageElement | null;
    return proxy?.dataset.komaProxy === "1" && proxy.isConnected ? proxy : null;
  }
  return null;
}

const BG_HOST = "data-koma-bg-host";
const BG_ORIG_POSITION = "data-koma-orig-position";

/**
 * Makes a background-image element its own overlay positioning context
 * without moving it in the layout (no wrapper sibling, so block/flex page
 * layout and the element's own dimensions are untouched). Only a
 * `position:static` element is promoted to relative, and its original
 * inline position is recorded so removeOverlay can restore it exactly.
 */
function ensureBackgroundHost(el: HTMLElement): HTMLElement {
  if (el.getAttribute(BG_HOST) !== "1") {
    el.setAttribute(BG_HOST, "1");
    if (el.getAttribute(BG_ORIG_POSITION) === null) {
      el.setAttribute(BG_ORIG_POSITION, el.style.position ?? "");
    }
  }
  if (window.getComputedStyle(el).position === "static") {
    el.style.position = "relative";
  }
  return el;
}

function restoreBackgroundHost(el: HTMLElement) {
  el.style.position = el.getAttribute(BG_ORIG_POSITION) ?? "";
}

function wrapImage(img: HTMLImageElement): HTMLElement {
  const existing = img.parentElement;
  if (existing?.getAttribute(WRAPPER) === "1") return existing;
  const wrap = document.createElement("span");
  wrap.setAttribute(WRAPPER, "1");
  wrap.style.cssText =
    "position:relative;display:inline-block;line-height:0;max-width:100%;";
  img.after(wrap);
  wrap.appendChild(img);
  return wrap;
}

function removeOverlay(c: CandidateRecord) {
  if (c.kind === "background") {
    const el = c.element;
    if (!el || !el.isConnected) return;
    el.querySelector(`:scope > [${OVERLAY}="1"]`)?.remove();
    if (el.getAttribute(BG_HOST) === "1") restoreBackgroundHost(el);
    return;
  }
  const img = imageForOverlay(c);
  const parent = img?.parentElement;
  if (!parent || parent.getAttribute(WRAPPER) !== "1") return;
  parent.querySelector(`[${OVERLAY}="1"]`)?.remove();
}
