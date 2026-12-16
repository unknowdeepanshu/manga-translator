import { sleep, captureVisibleRegion, intersectViewport, loadImage } from './screenshot-capture';
import { assertUsableBlob } from '~/utils/image-validation';
import type { BackgroundResponse } from '~/types/messages';
import type { CandidateRecord } from '~/stores/image-store';

/**
 * Image extraction, in order of preference:
 *  1. Direct fetch via background service worker (host_permissions allow cross-origin fetch).
 *  2. Canvas pixels (when same-origin / not tainted).
 *  3. Screenshot crop of the visible area (protected / CORS-blocked images).
 * Kept separate from UI components.
 */
export async function extractImage(candidate: CandidateRecord): Promise<Blob> {
  const errors: string[] = [];

  // --- Step 1: Direct fetch via background worker ---
  // The background service worker (MV3 host_permissions: <all_urls>) can fetch
  // cross-origin images that the page's content script cannot read via canvas.
  // This is the preferred method for cross-origin CDN images, lazy-loaded images,
  // and images outside the viewport.
  const url = candidate.src;
  if (url && !url.startsWith('data:') && !url.startsWith('blob:')) {
    try {
      const blob = await fetchViaBackground(url);
      assertUsableBlob(blob);
      return blob;
    } catch (e) {
      errors.push(`fetch: ${msg(e)}`);
    }
  } else if (url?.startsWith('data:')) {
    try {
      const blob = await (await fetch(url)).blob();
      assertUsableBlob(blob);
      return blob;
    } catch (e) {
      errors.push(`data URL: ${msg(e)}`);
    }
  }

  // --- Step 2: Canvas pixels (same-origin / not tainted) ---
  if (candidate.kind === 'canvas') {
    if (!candidate.element || !candidate.element.isConnected) {
      errors.push('canvas: element is no longer on the page (removed or replaced); rescan detections');
    } else {
      try {
        const blob = await canvasToBlob(candidate.element as HTMLCanvasElement);
        assertUsableBlob(blob);
        return blob;
      } catch (e) {
        errors.push(`canvas: ${msg(e)}`);
      }
    }
  }

  // --- Step 3: Screenshot fallback ---
  // Works for protected / CORS-blocked images. Handles scrolling of the element
  // and its parent containers, and captures in multiple sections for tall images.
  if (!candidate.element) {
    errors.push('screenshot: this candidate has no page element to capture');
  } else if (!candidate.element.isConnected) {
    errors.push('screenshot: element is no longer on the page (removed or replaced); rescan detections');
  } else {
    try {
      const blob = await screenshotWithScroll(candidate.element);
      assertUsableBlob(blob);
      return blob;
    } catch (e) {
      errors.push(`screenshot: ${msg(e)}`);
    }
  }

  throw new Error(`Could not extract this image. ${errors.join(' ')}`);
}

interface SavedScroll {
  el: HTMLElement;
  left: number;
  top: number;
}

/** Nearest ancestor that actually scrolls (a manhwa reader pane, modal, …). */
function findScroller(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  let depth = 0;
  while (node && depth++ < 12) {
    const style = window.getComputedStyle(node);
    const scrollable =
      (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowX === 'auto' || style.overflowX === 'scroll') &&
      (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1);
    if (scrollable) return node;
    node = node.parentElement;
  }
  return null;
}

/**
 * Scrolls the element into view (including any ancestor reader container),
 * captures it — in stitched sections when it is taller than the viewport —
 * and ALWAYS restores the page/container scroll positions (try/finally),
 * including on capture failures and early returns.
 */
async function screenshotWithScroll(el: HTMLElement): Promise<Blob> {
  if (!el || !el.isConnected) {
    throw new Error('Image element is no longer on the page (removed or replaced); rescan detections and retry.');
  }
  const startX = window.scrollX;
  const startY = window.scrollY;
  const scroller = findScroller(el);
  const saved: SavedScroll[] = scroller
    ? [{ el: scroller, left: scroller.scrollLeft, top: scroller.scrollTop }]
    : [];

  const scrollByStep = (dyCss: number) => {
    if (scroller) scroller.scrollTop += dyCss;
    else window.scrollBy(0, dyCss);
  };

  try {
    el.scrollIntoView({ block: 'start', inline: 'center' });
    await sleep(250);
    if (!el.isConnected) throw new Error('Image element was removed from the page during capture.');

    const rect = el.getBoundingClientRect();
    const visible = intersectViewport(rect);
    // Fits in one viewport: single crop, exactly as before.
    if (visible && rect.height <= window.innerHeight && rect.width <= window.innerWidth) {
      return await captureVisibleRegion(visible);
    }
    return await captureTallStitched(el, scrollByStep);
  } finally {
    for (const s of saved.reverse()) {
      if (s.el.isConnected) { s.el.scrollLeft = s.left; s.el.scrollTop = s.top; }
    }
    window.scrollTo(startX, startY);
  }
}

interface Slice {
  img: HTMLImageElement;
  objectUrl: string;
  /** CSS px of this slice already covered by earlier slices (to skip). */
  skipTopCss: number;
  /** CSS px of new content this slice contributes. */
  newHeightCss: number;
  visibleHeightCss: number;
  viewportWidthCss: number;
}

/**
 * Captures a taller-than-viewport element in overlapping sections and
 * stitches them by measured element-relative coordinates: each new slice
 * contributes only the part below everything captured so far, so seams
 * neither duplicate nor drop rows regardless of scroll landing accuracy.
 */
async function captureTallStitched(
  el: HTMLElement,
  scrollByStep: (dyCss: number) => void,
): Promise<Blob> {
  const slices: Slice[] = [];
  const objectUrls: string[] = [];
  let coveredBottomCss = 0; // element-relative CSS px captured so far
  let lastTotalHeightCss = 0;
  let alignedTop = false;
  let staleRounds = 0;

  try {
    for (let iteration = 0; iteration < 200; iteration++) {
      if (!el.isConnected) throw new Error('Image element was removed from the page during tall capture.');
      const rect = el.getBoundingClientRect();
      const totalHeightCss = rect.height;
      lastTotalHeightCss = totalHeightCss;
      if (!(totalHeightCss > 0)) throw new Error('Image element has no measurable height during capture.');

      // First pass only: if a sticky header pushed the top above the
      // viewport, scroll it back to y=0 so row 0 is actually captured.
      if (!alignedTop && coveredBottomCss === 0 && rect.top < 0) {
        scrollByStep(rect.top); // negative: scroll up by the hidden amount
        await sleep(200);
        continue;
      }
      alignedTop = true;

      const visible = intersectViewport(rect);
      if (visible) {
        const topRelCss = visible.y - rect.y;
        const bottomRelCss = topRelCss + visible.height;
        if (bottomRelCss > coveredBottomCss + 0.5) {
          if (topRelCss > coveredBottomCss + 1 && coveredBottomCss > 0) {
            throw new Error('Tall capture lost sync with the element (gap between sections); the page layout shifted during capture.');
          }
          const blob = await captureVisibleRegion(visible);
          const objectUrl = URL.createObjectURL(blob);
          objectUrls.push(objectUrl);
          const img = await loadImage(objectUrl);
          slices.push({
            img,
            objectUrl,
            skipTopCss: Math.max(0, coveredBottomCss - topRelCss),
            newHeightCss: bottomRelCss - Math.max(coveredBottomCss, topRelCss),
            visibleHeightCss: visible.height,
            viewportWidthCss: visible.width,
          });
          coveredBottomCss = bottomRelCss;
          staleRounds = 0;
          if (coveredBottomCss >= totalHeightCss - 1) break;
        }
      }

      // Advance by one viewport minus a safety overlap; the stitch uses
      // measured rects, so the overlap is trimmed exactly, not duplicated.
      const overlapCss = Math.min(160, Math.max(24, window.innerHeight * 0.08));
      const stepCss = Math.max(80, (visible?.height ?? window.innerHeight) - overlapCss);
      const before = coveredBottomCss;
      scrollByStep(stepCss);
      await sleep(250);
      if (coveredBottomCss === before && ++staleRounds >= 3) {
        throw new Error(
          'Could not scroll through this tall image (the reader may virtualize its pages). ' +
          'Try scrolling it fully into view manually, or use Screenshot mode.',
        );
      }
    }
  } catch (e) {
    // Capture failed part-way: release every section URL before propagating.
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
    throw e;
  }

  if (slices.length === 0 || coveredBottomCss <= 0) {
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
    throw new Error('Tall image capture produced no sections.');
  }
  if (coveredBottomCss < lastTotalHeightCss - 1) {
    // Ran out of iterations without reaching the bottom: fail honestly
    // instead of uploading a silently truncated page.
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
    throw new Error(
      `Tall capture stopped at ${Math.round(coveredBottomCss)} of ${Math.round(lastTotalHeightCss)} px; ` +
      'the page layout may have shifted during capture. Retry the extraction.',
    );
  }

  try {
    const destWidth = Math.max(...slices.map((s) => s.img.naturalWidth));
    if (!(destWidth > 0)) throw new Error('Captured sections have no measurable width.');
    let destHeight = 0;
    const laidOut = slices.map((s) => {
      const scaleY = s.img.naturalHeight / Math.max(1, s.visibleHeightCss);
      const scaleX = destWidth / Math.max(1, s.img.naturalWidth);
      const skipTopDev = Math.min(s.img.naturalHeight, Math.round(s.skipTopCss * scaleY));
      const srcHeightDev = Math.max(0, s.img.naturalHeight - skipTopDev);
      const dstHeight = Math.max(1, Math.round(s.newHeightCss * scaleY * scaleX));
      const entry = { slice: s, skipTopDev, srcHeightDev, dstHeight };
      destHeight += dstHeight;
      return entry;
    });

    const canvas = document.createElement('canvas');
    canvas.width = destWidth;
    canvas.height = Math.max(1, destHeight);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not stitch tall screenshot sections.');
    let y = 0;
    for (const { slice, skipTopDev, srcHeightDev, dstHeight } of laidOut) {
      ctx.drawImage(
        slice.img,
        0, skipTopDev, slice.img.naturalWidth, srcHeightDev,
        0, y, destWidth, dstHeight,
      );
      y += dstHeight;
    }
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Tall screenshot stitch failed.'))), 'image/jpeg', 0.92),
    );
  } finally {
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
  }
}

/** Direct image fetch via the background service worker. */
async function fetchViaBackground(url: string): Promise<Blob> {
  const resp = (await chrome.runtime.sendMessage({ type: 'koma:fetch-image', url })) as BackgroundResponse;
  if (!resp.ok) throw new Error(resp.error);
  if (!('dataUrl' in resp)) throw new Error('Unexpected response from background worker.');
  // The background worker returns a data URL; decode it to a Blob.
  const blob = await (await fetch(resp.dataUrl)).blob();
  assertUsableBlob(blob);
  return blob;
}

/** Converts a canvas to a Blob. */
function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (!canvas) {
      reject(new Error('Canvas element is missing (removed or replaced on the page).'));
      return;
    }
    try {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas is empty.'))), 'image/png');
    } catch {
      reject(new Error('Canvas pixels are blocked by cross-origin protection.'));
    }
  });
}

/** Downloads the original (or cleaned) image. */
export async function downloadOriginal(candidate: CandidateRecord): Promise<void> {
  const blob = candidate.blob ?? (await extractImage(candidate));
  const reader = new FileReader();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Could not read image for download.'));
    reader.readAsDataURL(blob);
  });
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
  const resp = (await chrome.runtime.sendMessage({
    type: 'koma:download', dataUrl, filename: `koma-original.${ext}`,
  })) as BackgroundResponse;
  if (!resp.ok) throw new Error(resp.error);
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
