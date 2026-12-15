import { imageStore, type CandidateRecord } from "~/stores/image-store";
import type { TextRegion } from "~/types/image";

/**
 * Shows/hides translated images in place on the page.
 * Originals are always retained (element.src / dataset attributes) so the
 * user can restore them. Layout is preserved: we only swap the source.
 */
const ORIGINAL_SRC = "data-koma-original-src";
const ORIGINAL_BG = "data-koma-original-bg";
const WRAPPER = "data-koma-wrapper";
const OVERLAY = "data-koma-overlay";

export const EDIT_REGION_EVENT = "koma:edit-region";

export interface EditRegionEventDetail {
  candidateId: string;
  regionId: string;
}

/** Apply a translated image URL to the candidate and render overlays. */
export function applyTranslation(c: CandidateRecord, translatedUrl: string) {
  imageStore.patch(c.id, { translatedUrl, showingOriginal: false });
  if (c.kind === "screenshot" || !c.element) return; // no page element to swap
  const el = c.element;
  if (c.kind === "img") {
    const img = el as HTMLImageElement;
    if (!img.getAttribute(ORIGINAL_SRC))
      img.setAttribute(ORIGINAL_SRC, img.currentSrc || img.src);
    img.src = translatedUrl;
  } else if (c.kind === "background") {
    if (!el.getAttribute(ORIGINAL_BG))
      el.setAttribute(ORIGINAL_BG, el.style.backgroundImage);
    el.style.backgroundImage = `url("${translatedUrl}")`;
  } else if (c.kind === "canvas") {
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
  if (c.kind === "screenshot" || !c.element) return; // preview toggle handled by UI state
  const el = c.element;
  if (c.kind === "img") {
    const img = el as HTMLImageElement;
    img.src =
      original ?
        (img.getAttribute(ORIGINAL_SRC) ?? img.src)
      : (c.translatedUrl ?? img.src);
  } else if (c.kind === "background") {
    el.style.backgroundImage =
      original ?
        (el.getAttribute(ORIGINAL_BG) ?? "")
      : `url("${c.translatedUrl}")`;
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

/** Check for overlap with previously placed regions and adjust position. */
function adjustForOverlap(
  domDiv: HTMLElement,
  existingDivs: HTMLElement[],
  scaleX: number,
  scaleY: number,
  region: TextRegion,
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number } {
  // Simple overlap detection: if the new region overlaps any existing one,
  // shift it down by the height plus a small gap.
  for (const existing of existingDivs) {
    const rect1 = domDiv.getBoundingClientRect();
    const rect2 = existing.getBoundingClientRect();
    // If overlapping horizontally and vertically
    if (
      rect1.left < rect2.right &&
      rect1.right > rect2.left &&
      rect1.top < rect2.bottom &&
      rect1.bottom > rect2.top
    ) {
      // Shift down by height + 4px gap
      y += height + 4;
    }
  }
  return { x, y };
}

/** Renders editable backend text regions over a translated <img>. */
export function renderRegionOverlay(c: CandidateRecord) {
  if (!c.element || c.kind === "screenshot") return;
  removeOverlay(c);
  if (c.showingOriginal || !c.regions?.length) return;
  const img = imageForOverlay(c);
  if (!img) return;
  // Use displayed image dimensions for scaling; fall back to natural dimensions.
  const displayedWidth = img.clientWidth || 1;
  const displayedHeight = img.clientHeight || 1;
  const scaleX = displayedWidth / Math.max(1, c.naturalWidth);
  const scaleY = displayedHeight / Math.max(1, c.naturalHeight);
  if (
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY) ||
    scaleX <= 0 ||
    scaleY <= 0
  )
    return;

  const host = wrapImage(img);
  const overlay = document.createElement("div");
  overlay.setAttribute(OVERLAY, "1");
  overlay.style.cssText =
    "position:absolute;inset:0;pointer-events:none;overflow:hidden;user-select:none;touch-action:manipulation;";
  const placedDivs: HTMLElement[] = [];

  for (const r of c.regions) {
    if (r.hidden || r.enabled === false || !r.text.trim()) continue;

    // Calculate scale-based position and dimensions.
    const left = (r.x + (r.offsetX ?? 0)) * scaleX;
    const top = (r.y + (r.offsetY ?? 0)) * scaleY;
    const originalWidth = r.width;
    const originalHeight = r.height;

    // Determine writing mode direction: target-language-aware.
    const direction = getWritingModeDirection(r);

    // Calculate appropriate font size.
    const fontSize = calculateFontSize(
      r,
      scaleX,
      scaleY,
      c.naturalWidth ?? 1,
      c.naturalHeight ?? 1,
    );

    // Calculate text width allowing for translation expansion.
    const translationLength = r.text.length;
    const width = calculateTextWidth(
      r,
      scaleX,
      translationLength,
      originalWidth,
    );

    // Calculate height based on font size and direction.
    const height =
      direction === "vertical" ?
        Math.max(originalHeight * scaleY, fontSize * 1.5)
      : Math.max(fontSize * 1.2, originalHeight * scaleY);

    // Apply overlap adjustment.
    const { x, y } = adjustForOverlap(
      null as any,
      placedDivs,
      scaleX,
      scaleY,
      r,
      left,
      top,
      width,
      height,
    );

    const d = document.createElement("div");
    d.textContent = r.text;
    d.title =
      r.originalText ?
        `Original: ${r.originalText}\nClick to edit in Koma`
      : "Click to edit in Koma";
    d.dataset.komaRegionId = r.id;
    d.style.cssText = cssForRegion(
      r,
      direction,
      scaleX,
      scaleY,
      fontSize,
      width,
      height,
      left,
      top,
    );
    placedDivs.push(d);

    d.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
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
    "cursor:pointer",
    "display:flex",
    vertical ? "flex-direction:column" : "flex-direction:row",
    "align-items:center",
    "justify-content:center",
    "text-align:" + (r.textAlign ?? "center"),
    "font-family:" + cssFontFamily(r.fontFamily),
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

function cssFontFamily(fontFamily?: string): string {
  if (!fontFamily) return "inherit";
  // Backend values may already be a full stack ("Arial, sans-serif").
  if (fontFamily.includes(",")) return fontFamily;
  return `"${fontFamily}", sans-serif"`;
}

function imageForOverlay(c: CandidateRecord): HTMLImageElement | null {
  if (c.kind === "img") return c.element as HTMLImageElement;
  if (c.kind === "canvas") {
    const proxy = c.element?.nextElementSibling as HTMLImageElement | null;
    return proxy?.dataset.komaProxy === "1" ? proxy : null;
  }
  return null;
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
  const img = imageForOverlay(c);
  const parent = img?.parentElement;
  if (!parent || parent.getAttribute(WRAPPER) !== "1") return;
  parent.querySelector(`[${OVERLAY}="1"]`)?.remove();
}
