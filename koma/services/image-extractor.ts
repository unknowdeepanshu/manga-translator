import { sleep, captureVisibleRegion, intersectViewport, loadImage } from './screenshot-capture';
import { assertUsableBlob } from '~/utils/image-validation';
import { bgUrl, resolveImgSrc } from './image-detector';
import type { BackgroundResponse } from '~/types/messages';
import type { ImageKind } from '~/types/image';
import { imageStore, type CandidateRecord } from '~/stores/image-store';

/**
 * Image capture — screenshot-only, via Chrome Extension APIs:
 * `chrome.tabs.captureVisibleTab` (through the background worker) cropped
 * to the element's measured rectangle, stitched by image-local coordinates
 * when taller than the viewport (`screenshotWithScroll`). There is no
 * URL fetching, no page-canvas reading, and no other extraction pipeline:
 * if Chrome blocks capture, the caller gets a clear error and a retry —
 * never a silent switch to another method. DOM is used only to detect and
 * measure elements. Captures are serialized (they drive page scroll) and
 * cancellable via AbortSignal; the user's scroll position is always
 * restored. Kept separate from UI components.
 */
export const CAPTURE_VISIBILITY_EVENT = 'koma:capture-visibility';

const inFlightExtractions = new Map<string, Promise<Blob>>();

export function extractImage(candidate: CandidateRecord, signal?: AbortSignal): Promise<Blob> {
  const running = inFlightExtractions.get(candidate.id);
  if (running) return running; // dedupe concurrent duplicate operations
  const run = extractImageOnce(candidate, signal)
    .then(async (blob) => {
      const info = await blobImageInfo(blob);
      const previous = imageStore.get(candidate.id)?.capturedUrl;
      const capturedUrl = URL.createObjectURL(blob);
      if (previous && previous !== capturedUrl && previous.startsWith('blob:')) URL.revokeObjectURL(previous);
      imageStore.patch(candidate.id, {
        capturedUrl,
        ...(info
          ? { extractedWidth: info.width, extractedHeight: info.height, extractedMime: info.mime }
          : {}),
      });
      return blob;
    })
    .finally(() => inFlightExtractions.delete(candidate.id));
  inFlightExtractions.set(candidate.id, run);
  return run;
}

/** Best-effort decode of extracted dimensions/MIME for status reporting. */
async function blobImageInfo(blob: Blob): Promise<{ width: number; height: number; mime: string } | null> {
  try {
    const bmp = await createImageBitmap(blob);
    const info = { width: bmp.width, height: bmp.height, mime: blob.type };
    bmp.close();
    return info.width > 0 && info.height > 0 ? info : null;
  } catch {
    return null;
  }
}

async function extractImageOnce(candidate: CandidateRecord, signal?: AbortSignal): Promise<Blob> {
  if (signal?.aborted) throw new Error('Capture cancelled.');
  // Screenshot-kind candidates already hold their captured blob (manual
  // Screenshot mode); everything else is captured from the page element.
  if (!candidate.element) {
    throw new Error('Could not capture this image: it has no page element to screenshot. Use Screenshot mode, then retry.');
  }
  // A disconnected element is not fatal here: the capture session tries to
  // re-identify the re-rendered element by identity before giving up.
  try {
    const blob = await withScreenshotLock(() => screenshotWithScroll(candidate, signal));
    assertUsableBlob(blob);
    return blob;
  } catch (e) {
    // Cancellation keeps its own plain message; capture blocks (Chrome
    // permission/tab restrictions) are surfaced by the background worker.
    if (signal?.aborted) throw new Error('Capture cancelled.', { cause: e });
    throw new Error(`Screenshot capture failed: ${msg(e)}`, { cause: e });
  }
}

/** Screenshot capture mutates page scroll; serialize it process-wide. */
let screenshotChain: Promise<void> = Promise.resolve();
function withScreenshotLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = screenshotChain.then(fn);
  screenshotChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Waits (bounded) for a lazy <img> to actually load its bitmap after being
 * scrolled into view, so the screenshot fallback captures the page image
 * rather than a placeholder. Non-images and already-loaded images return
 * immediately; timeout is not an error — capture proceeds best-effort.
 */
async function waitForImageLoad(el: HTMLElement, timeoutMs = 8000): Promise<void> {
  if (!(el instanceof HTMLImageElement)) return;
  const unloaded =
    !el.complete ||
    el.naturalWidth === 0 ||
    (el.naturalWidth <= 2 && el.clientWidth >= 280); // 1x1 lazy placeholder
  if (!unloaded) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(finish, timeoutMs);
    function finish() {
      clearTimeout(timer);
      el.removeEventListener('load', finish);
      el.removeEventListener('error', finish);
      resolve();
    }
    el.addEventListener('load', finish);
    el.addEventListener('error', finish);
  });
}

interface SavedScroll {
  el: HTMLElement;
  left: number;
  top: number;
}

/**
 * Logical capture identity: enough metadata to re-find the same rendered
 * image after a virtualized reader removes/recreates its DOM node. The
 * session (not the HTMLElement) is the source of truth across scrolling.
 */
export interface CaptureIdentity {
  kind: ImageKind;
  src: string;
  alt: string;
  naturalWidth: number;
  naturalHeight: number;
  widthCss: number;
  heightCss: number;
}

export function identityMatches(expected: CaptureIdentity, actual: CaptureIdentity): boolean {
  if (expected.kind !== actual.kind) return false;
  if (expected.kind === 'img' || expected.kind === 'background') {
    // Strict source identity: never stitch the next page onto this one.
    if (!expected.src || !actual.src || actual.src !== expected.src) return false;
  } else if (expected.kind === 'canvas') {
    if (actual.naturalWidth !== expected.naturalWidth || actual.naturalHeight !== expected.naturalHeight) return false;
  }
  // CSS-size tolerance (canvas bitmap size is already matched exactly above;
  // its CSS size may legitimately differ from the bitmap size).
  if (expected.kind !== 'canvas') {
    if (expected.widthCss > 0 && actual.widthCss > 0 && Math.abs(actual.widthCss - expected.widthCss) > 4) return false;
    if (expected.heightCss > 0 && actual.heightCss > 0 && Math.abs(actual.heightCss - expected.heightCss) > 4) return false;
  }
  return true;
}

function identityOf(el: HTMLElement): CaptureIdentity {
  if (el instanceof HTMLImageElement) {
    return {
      kind: 'img',
      src: resolveImgSrc(el).src || el.currentSrc || el.src || '',
      alt: el.alt ?? '',
      naturalWidth: el.naturalWidth,
      naturalHeight: el.naturalHeight,
      widthCss: el.clientWidth,
      heightCss: el.clientHeight,
    };
  }
  if (el instanceof HTMLCanvasElement) {
    return {
      kind: 'canvas',
      src: '',
      alt: '',
      naturalWidth: el.width,
      naturalHeight: el.height,
      widthCss: el.clientWidth,
      heightCss: el.clientHeight,
    };
  }
  return {
    kind: 'background',
    src: bgUrl(el),
    alt: '',
    naturalWidth: 0,
    naturalHeight: 0,
    widthCss: el.clientWidth,
    heightCss: el.clientHeight,
  };
}

function identityFromCandidate(candidate: CandidateRecord): CaptureIdentity {
  const el = candidate.element;
  if (el && el.isConnected) {
    const live = identityOf(el);
    return live.src ? live : { ...live, src: candidate.src || live.src };
  }
  return {
    kind: candidate.kind === 'screenshot' ? 'img' : candidate.kind,
    src: candidate.src || '',
    alt: '',
    naturalWidth: candidate.naturalWidth || candidate.width || 0,
    naturalHeight: candidate.naturalHeight || candidate.height || 0,
    widthCss: candidate.width || 0,
    heightCss: candidate.height || 0,
  };
}

/** All currently-rendered elements matching the session identity. */
function findRenderedMatches(identity: CaptureIdentity): HTMLElement[] {
  const out: HTMLElement[] = [];
  const consider = (el: HTMLElement) => {
    if (el.closest('[data-koma-ui]')) return;
    if (identityMatches(identity, identityOf(el))) out.push(el);
  };
  document.querySelectorAll('img, canvas').forEach((el) => consider(el as HTMLElement));
  if (identity.kind === 'background') {
    document
      .querySelectorAll<HTMLElement>('div, section, article, figure, a, span')
      .forEach(consider);
  }
  return out;
}

function isRenderedReady(el: HTMLElement): boolean {
  if (el instanceof HTMLImageElement) {
    // Placeholder bitmaps (1x1 lazy) are not ready; a complete real bitmap is.
    return el.complete && el.naturalWidth > 2;
  }
  return true;
}

interface CaptureSession {
  candidateId: string;
  identity: CaptureIdentity;
  /** Currently bound element; may be replaced mid-session by re-identification. */
  element: HTMLElement | null;
  expectedHeightCss: number;
  /** Scrollable candidates, nearest first; `null` entries mean the window. */
  scrollers: (HTMLElement | null)[];
  scrollerIndex: number;
  savedScrolls: SavedScroll[];
}

/** Ancestor scroll containers (incl. overflow:hidden JS-scrolled panes the
 *  old auto/scroll-only probe missed), nearest first, window last. */
function scrollerCandidates(el: HTMLElement): (HTMLElement | null)[] {
  const list: (HTMLElement | null)[] = [];
  let node: HTMLElement | null = el.parentElement;
  let depth = 0;
  while (node && depth++ < 16) {
    const style = window.getComputedStyle(node);
    const scrollable =
      (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowX === 'auto' || style.overflowX === 'scroll' ||
        style.overflowY === 'hidden' || style.overflowY === 'clip') &&
      (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1);
    if (scrollable) list.push(node);
    node = node.parentElement;
  }
  list.push(null); // window fallback, verified by actual movement below
  return list;
}

function getScrollTop(target: HTMLElement | null): number {
  return target ? target.scrollTop : window.scrollY;
}

function applyScroll(target: HTMLElement | null, dyCss: number): void {
  if (target) target.scrollTop += dyCss;
  else window.scrollBy(0, dyCss);
}

/**
 * Scroll one step on the first candidate scroller that ACTUALLY moves.
 * Requested movement is never trusted: the scroll position is measured
 * before/after, and candidates that don't move are skipped permanently.
 */
async function scrollStep(session: CaptureSession, dyCss: number): Promise<boolean> {
  for (let i = session.scrollerIndex; i < session.scrollers.length; i++) {
    const target = session.scrollers[i];
    const before = getScrollTop(target);
    applyScroll(target, dyCss);
    await sleep(150);
    const after = getScrollTop(target);
    if (Math.abs(after - before) >= 1) {
      session.scrollerIndex = i;
      return true;
    }
  }
  session.scrollerIndex = session.scrollers.length;
  return false;
}

/**
 * Resolve the element currently rendering the session's logical image.
 * Fast path: the bound element is still connected and still *is* this
 * image (recycled nodes whose source changed are rejected). Otherwise a
 * bounded stabilization search re-identifies the re-rendered element by
 * strict identity — never by dimensions alone.
 */
async function resolveSessionElement(session: CaptureSession, signal?: AbortSignal): Promise<HTMLElement> {
  const bound = session.element;
  if (bound?.isConnected && identityMatches(session.identity, identityOf(bound))) {
    return bound;
  }
  let lastMatch: HTMLElement | null = null;
  for (let attempt = 0; attempt < 17; attempt++) {
    if (signal?.aborted) throw new Error('Capture cancelled.');
    const matches = findRenderedMatches(session.identity);
    if (matches.length > 1) {
      throw new Error(
        'Capture could not safely continue: multiple rendered images match the selected image and the correct one cannot be determined. ' +
        'Rescan and retry, or use Screenshot mode.',
      );
    }
    if (matches.length === 1) {
      lastMatch = matches[0];
      if (isRenderedReady(lastMatch)) {
        session.element = lastMatch;
        return lastMatch;
      }
    }
    await sleep(120);
  }
  if (lastMatch) {
    session.element = lastMatch;
    return lastMatch;
  }
  throw new Error(
    'Capture could not safely continue: the original element was removed during capture and the same image could not be identified in the re-rendered reader ' +
    '(refusing to guess, to avoid capturing the wrong page). Rescan and retry, or use Screenshot mode for the visible section.',
  );
}

/**
 * Scrolls the target into view (including any ancestor reader container),
 * captures it — in stitched sections when it is taller than the viewport —
 * and ALWAYS restores the page/container scroll positions (try/finally),
 * including on capture failures and early returns. The session survives
 * the reader removing/recreating the target element mid-capture.
 */
async function screenshotWithScroll(candidate: CandidateRecord, signal?: AbortSignal): Promise<Blob> {
  const startEl = candidate.element;
  if (!startEl) {
    throw new Error('Image element is no longer on the page (removed or replaced); rescan detections and retry.');
  }
  const startX = window.scrollX;
  const startY = window.scrollY;
  const identity = identityFromCandidate(candidate);
  const seedEl = startEl.isConnected ? startEl : (await resolveSessionElement(
    { candidateId: candidate.id, identity, element: null, expectedHeightCss: 0, scrollers: [], scrollerIndex: 0, savedScrolls: [] },
    signal,
  ).catch(() => null));
  if (!seedEl) {
    throw new Error(
      'Capture could not safely continue: the selected image is not currently rendered and could not be identified. ' +
      'Scroll it into view, rescan, and retry — or use Screenshot mode.',
    );
  }
  const scrollers = scrollerCandidates(seedEl);
  const saved: SavedScroll[] = scrollers
    .filter((t): t is HTMLElement => t !== null)
    .map((el) => ({ el, left: el.scrollLeft, top: el.scrollTop }));
  const session: CaptureSession = {
    candidateId: candidate.id,
    identity,
    element: seedEl,
    expectedHeightCss: seedEl.getBoundingClientRect().height,
    scrollers,
    scrollerIndex: 0,
    savedScrolls: saved,
  };

  // Virtualized readers remove/recreate elements while we scroll; pausing
  // pruning keeps this candidate (preview/status) alive for the session.
  imageStore.setPrunePaused(true);
  // Hide Koma's own UI for the duration so it can never appear in a capture
  // (KomaRoot listens for this; the 250ms settle below lets it re-render).
  window.dispatchEvent(new CustomEvent(CAPTURE_VISIBILITY_EVENT, { detail: { active: true } }));
  try {
    if (signal?.aborted) throw new Error('Capture cancelled.');
    // Scrolling into view first triggers IntersectionObserver lazy loaders.
    seedEl.scrollIntoView({ block: 'start', inline: 'center' });
    await sleep(250);
    if (seedEl.isConnected) await waitForImageLoad(seedEl);
    if (signal?.aborted) throw new Error('Capture cancelled.');

    const el = await resolveSessionElement(session, signal);
    session.element = el;
    // Fresh measurement after scrolling — never reuse pre-scroll geometry.
    const rect = el.getBoundingClientRect();
    session.expectedHeightCss = rect.height;
    const visible = intersectViewport(rect);
    // Fits in one viewport: single crop.
    if (visible && rect.height <= window.innerHeight && rect.width <= window.innerWidth) {
      return await captureVisibleRegion(visible);
    }
    return await captureTallStitched(session, signal);
  } finally {
    imageStore.setPrunePaused(false);
    for (const s of saved.reverse()) {
      if (s.el.isConnected) { s.el.scrollLeft = s.left; s.el.scrollTop = s.top; }
    }
    window.scrollTo(startX, startY);
    window.dispatchEvent(new CustomEvent(CAPTURE_VISIBILITY_EVENT, { detail: { active: false } }));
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
  session: CaptureSession,
  signal?: AbortSignal,
): Promise<Blob> {
  const slices: Slice[] = [];
  const objectUrls: string[] = [];
  let coveredBottomCss = 0; // image-relative CSS px captured so far (coverage map)
  let lastTotalHeightCss = session.expectedHeightCss;
  let alignedTop = false;
  let noProgressRounds = 0;

  try {
    for (let iteration = 0; iteration < 200; iteration++) {
      if (signal?.aborted) throw new Error('Capture cancelled.');
      // Re-resolve every round: virtualized readers may have removed or
      // recreated the node since the last section. Identity is strict, so
      // a neighbouring page is never stitched onto this image.
      const el = await resolveSessionElement(session, signal);
      const rect = el.getBoundingClientRect();
      const totalHeightCss = rect.height;
      lastTotalHeightCss = totalHeightCss;
      if (!(totalHeightCss > 0)) {
        throw new Error('Capture could not measure the re-rendered image (no measurable height); the reader may still be rendering — retry, or use Screenshot mode.');
      }
      if (Math.abs(totalHeightCss - session.expectedHeightCss) > 4) {
        throw new Error(
          `Capture aborted: the image changed dimensions during capture (expected ${Math.round(session.expectedHeightCss)}px tall, now ${Math.round(totalHeightCss)}px). ` +
          'No image was produced; rescan and retry.',
        );
      }

      // First pass only: if a sticky header pushed the top above the
      // viewport, scroll it back to y=0 so row 0 is actually captured.
      if (!alignedTop && coveredBottomCss === 0 && rect.top < 0) {
        await scrollStep(session, rect.top); // negative: scroll up by the hidden amount
        await sleep(200);
        continue;
      }
      alignedTop = true;

      const visible = intersectViewport(rect);
      let capturedNew = false;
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
          capturedNew = true;
          noProgressRounds = 0;
          if (coveredBottomCss >= totalHeightCss - 1) break;
        }
      }
      if (!capturedNew) noProgressRounds++;

      // Advance by one viewport minus a safety overlap on the first scroller
      // that ACTUALLY moves; the stitch uses measured rects, so overlap is
      // trimmed exactly, not duplicated. Coverage is rechecked next round
      // after resolveSessionElement's bounded stabilization wait.
      const overlapCss = Math.min(160, Math.max(24, window.innerHeight * 0.08));
      const stepCss = Math.max(80, (visible?.height ?? window.innerHeight) - overlapCss);
      const moved = await scrollStep(session, stepCss);
      if (!moved) {
        throw new Error(
          'Capture could not scroll the reader: no scrolling container moved (the reader may use a custom/virtualized scroller Koma cannot drive). ' +
          'Scroll the image manually, or use Screenshot mode to capture the visible section.',
        );
      }
      if (noProgressRounds >= 3) {
        throw new Error(
          'Capture could not safely continue: scrolling moved the reader but the captured area did not advance ' +
          '(the reader appears to re-render the same viewport). No complete image was produced; use Screenshot mode for manual capture.',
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
