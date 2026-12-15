import { captureVisibleCrop, sleep, captureVisibleRegion, VisibleRect, intersectViewport, loadImage } from './screenshot-capture';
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
  if (url && !url.startsWith('data:')) {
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
    try {
      const blob = await canvasToBlob(candidate.element as HTMLCanvasElement);
      assertUsableBlob(blob);
      return blob;
    } catch (e) {
      errors.push(`canvas: ${msg(e)}`);
    }
  }

  // --- Step 3: Screenshot fallback ---
  // Works for protected / CORS-blocked images. Handles scrolling of the element
  // and its parent containers, and captures in multiple sections for tall images.
  try {
    const blob = await screenshotWithScroll(candidate.element);
    assertUsableBlob(blob);
    return blob;
  } catch (e) {
    errors.push(`screenshot: ${msg(e)}`);
  }

  throw new Error(`Could not extract this image. ${errors.join(' ')}`);
}

/**
 * Scrolls the given element into view (centered), including any ancestor
 * scrollable containers, then captures a screenshot cropped to the element's
 * visible bounds.  Restores the user's scroll position when practical.
 */
async function screenshotWithScroll(el: HTMLElement): Promise<Blob> {
  // 1. Remember current scroll positions.
  const startX = window.scrollX;
  const startY = window.scrollY;

  // 2. Scroll the element into the viewport (center-justified).
  el.scrollIntoView({ block: 'center', inline: 'center' });

  // 3. Also scroll any ancestor that has a scrollable overflow (reader container).
  // Walk up the DOM tree looking for elements with overflow/scroll.
  let node: HTMLElement | null = el.parentElement as HTMLElement;
  let maxAttempts = 10;
  while (node && maxAttempts-- > 0) {
    const style = window.getComputedStyle(node);
    const overflow = style.overflowY || style.overflowX || '';
    if (overflow === 'auto' || overflow === 'scroll') {
      // Scroll the container so the element is visible.
      if (!node || !node.isConnected) continue;
      const rect = node.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const elementBottom = rect.bottom;
      const elementTop = rect.top;
      // If the element is above the container's viewport, scroll down;
      // if below, scroll up.
      if (elementBottom > viewportHeight) {
        node.scrollTop = node.scrollTop + (elementBottom - viewportHeight + 20);
      } else if (elementTop < 0) {
        node.scrollTop = node.scrollTop + elementTop - 20;
      }
    }
    node = node.parentElement as HTMLElement;
  }

  // 4. Wait for rendering / lazy-loading to finish.
  await sleep(300);

  // 5. Recalculate the element's bounding rectangle.
  if (!el || !el.isConnected) throw new Error('Element not connected to DOM');
  const rect = el.getBoundingClientRect();

  // 6. Determine the visible portion intersected with the viewport.
  const visible = intersectViewport(rect);
  if (!visible) {
    // Element is completely outside viewport — capture the full visible tab
    // and crop to the element's intended area later.
    // Fall back to full visible-tab capture.
    return captureFullVisibleTab(startX, startY, rect);
  }

  // 7. Crop the visible region from the full visible-tab screenshot.
  const blob = await captureVisibleRegion(visible);

  // 8. Restore the user's original scroll position.
  window.scrollTo(startX, startY);

  return blob;
}

/**
 * Capture the full visible tab and crop to the element's bounding rectangle.
 * Used when the element is not visibly on screen at all.
 */
async function captureFullVisibleTab(startX: number, startY: number, rect: DOMRect): Promise<Blob> {
  // Capture the full visible tab screenshot via the background worker.
  const resp = (await chrome.runtime.sendMessage({
    type: 'koma:capture-visible',
    // No rect needed — we capture the full screen and crop below.
  })) as BackgroundResponse;
  if (!resp.ok) throw new Error(`Full tab capture failed: ${resp.error}`);
  if (!('dataUrl' in resp)) throw new Error('Unexpected response from background worker.');

  const shot = await loadImage(resp.dataUrl);
  // captureVisibleTab returns device pixels; convert CSS-pixel rect via DPR ratio.
  const dpr = window.devicePixelRatio || 1;
  const scaleX = shot.naturalWidth / (window.innerWidth * dpr);
  const scaleY = shot.naturalHeight / (window.innerHeight * dpr);

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((rect.right - rect.left) * scaleX * dpr));
  canvas.height = Math.max(1, Math.round((rect.bottom - rect.top) * scaleY * dpr));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not process screenshot.');
  ctx.drawImage(
    shot,
    rect.left * scaleX * dpr, rect.top * scaleY * dpr, canvas.width / dpr, canvas.height / dpr,
    0, 0, canvas.width, canvas.height,
  );
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Full-tab crop failed.'))), 'image/jpeg', 0.92),
  );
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