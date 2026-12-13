import { captureVisibleCrop, sleep } from './screenshot-capture';
import { assertUsableBlob } from '~/utils/image-validation';
import type { BackgroundResponse } from '~/types/messages';
import type { CandidateRecord } from '~/stores/image-store';

/**
 * Image extraction, in order of preference:
 *  1. canvas pixels (when same-origin / not tainted)
 *  2. direct fetch of the resolved URL via the background worker
 *     (host_permissions let MV3 fetch cross-origin resources the page cannot canvas-read)
 *  3. screenshot crop of the visible area (protected / CORS-blocked images)
 * Kept separate from UI components.
 */
export async function extractImage(candidate: CandidateRecord): Promise<Blob> {
  const errors: string[] = [];

  if (candidate.kind === 'canvas') {
    try {
      const blob = await canvasToBlob(candidate.element as HTMLCanvasElement);
      assertUsableBlob(blob);
      return blob;
    } catch (e) {
      errors.push(`canvas: ${msg(e)}`);
    }
  }

  const url = candidate.src;
  if (url && !url.startsWith('data:')) {
    try {
      return await fetchViaBackground(url);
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

  // Screenshot fallback (works for protected images; needs the element visible).
  try {
    if (!candidate.element) throw new Error('no page element for screenshot fallback');
    const blob = await screenshotWithScroll(candidate.element);
    assertUsableBlob(blob);
    return blob;
  } catch (e) {
    errors.push(`screenshot: ${msg(e)}`);
  }

  throw new Error(`Could not extract this image. ${errors.join(' ')}`);
}

async function screenshotWithScroll(el: HTMLElement): Promise<Blob> {
  const rect = el.getBoundingClientRect();
  const offscreen = rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth;
  const prevY = window.scrollY;
  const prevX = window.scrollX;
  if (offscreen) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    await sleep(450);
  }
  try {
    return await captureVisibleCrop(el);
  } finally {
    if (offscreen) window.scrollTo(prevX, prevY);
  }
}

async function fetchViaBackground(url: string): Promise<Blob> {
  const resp = (await chrome.runtime.sendMessage({ type: 'koma:fetch-image', url })) as BackgroundResponse;
  if (!resp.ok) throw new Error(resp.error);
  if (!('dataUrl' in resp)) throw new Error('Unexpected response from background worker.');
  const blob = await (await fetch(resp.dataUrl)).blob();
  assertUsableBlob(blob);
  return blob;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas is empty.'))), 'image/png');
    } catch {
      reject(new Error('Canvas pixels are blocked by cross-origin protection.'));
    }
  });
}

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
