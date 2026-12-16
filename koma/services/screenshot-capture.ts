import type { BackgroundResponse } from '~/types/messages';

/**
 * Interface for a rectangular region expressed in CSS pixels (viewport coords).
 */
export interface VisibleRect { x: number; y: number; width: number; height: number }

/**
 * Screenshot capture via the background worker (chrome.tabs.captureVisibleTab).
 * Only the cropped region ever leaves the device. Works on whatever is
 * currently visible in the viewport — including cross-origin-protected
 * images whose pixels cannot be read via canvas.
 */
/** Chrome throttles `captureVisibleTab` (~2/sec); space captures out. */
let lastCaptureAt = 0;
const MIN_CAPTURE_INTERVAL_MS = 500;

export async function captureVisibleRegion(rect: VisibleRect): Promise<Blob> {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 1 || rect.height < 1) {
    throw new Error('Invalid screenshot region.');
  }
  const waitMs = MIN_CAPTURE_INTERVAL_MS - (Date.now() - lastCaptureAt);
  if (waitMs > 0) await sleep(waitMs);
  lastCaptureAt = Date.now();
  const resp = (await chrome.runtime.sendMessage({
    type: 'koma:capture-visible',
    rect,
  })) as BackgroundResponse;
  if (!resp.ok) throw new Error(`Screenshot capture failed: ${resp.error}`);
  if (!('dataUrl' in resp)) throw new Error('Unexpected response from background worker.');

  const shot = await loadImage(resp.dataUrl);
  // captureVisibleTab returns device pixels; convert CSS-pixel rect via DPR ratio.
  const scaleX = shot.naturalWidth / window.innerWidth;
  const scaleY = shot.naturalHeight / window.innerHeight;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(rect.width * scaleX));
  canvas.height = Math.max(1, Math.round(rect.height * scaleY));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not process screenshot.');
  ctx.drawImage(
    shot,
    rect.x * scaleX, rect.y * scaleY, canvas.width, canvas.height,
    0, 0, canvas.width, canvas.height,
  );
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Screenshot crop failed.'))), 'image/jpeg', 0.92),
  );
}

/** Crops the visible part of a page element (extraction fallback). */
export async function captureVisibleCrop(el: HTMLElement): Promise<Blob> {
  if (!el || !el.isConnected) throw new Error('Element not connected to DOM');
  const rect = el.getBoundingClientRect();
  // Determine if any part of the element intersects the viewport.
  const visible = intersectViewport(rect);
  if (!visible) {
    // Honest failure instead of `null as any`: callers that need off-screen
    // elements scroll first (see screenshotWithScroll in image-extractor).
    throw new Error('Element is outside the viewport; scroll it into view before capturing.');
  }
  return captureVisibleRegion(visible);
}

/** Returns the intersection of a DOM rect with the viewport, or null if no overlap. */
export function intersectViewport(r: DOMRect): VisibleRect | null {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  const right = Math.min(window.innerWidth, r.right);
  const bottom = Math.min(window.innerHeight, r.bottom);
  if (right - x < 1 || bottom - y < 1) return null;
  return { x, y, width: right - x, height: bottom - y };
}

/** Loads a data URL as an HTMLImageElement. */
export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode screenshot.'));
    img.src = src;
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));