import { sleep, captureVisibleRegion, intersectViewport, loadImage, type VisibleRect } from './screenshot-capture';
import { firstSliceStartsAtTop } from '~/utils/capture-coverage';
import { assertUsableBlob } from '~/utils/image-validation';
import { bgUrl, resolveImgSrc } from './image-detector';
import type { BackgroundResponse } from '~/types/messages';
import type { ImageKind } from '~/types/image';
import { imageStore, type CandidateRecord } from '~/stores/image-store';

/**
 * Image acquisition — two stages, one output pipeline:
 *  Stage 1 (primary): the pre-existing Chrome Extension API extraction —
 *    fetch the candidate URL through the background service worker
 *    (`koma:fetch-image`, host_permissions), validate decode/dimensions.
 *    Data/blob URLs are decoded in place (no network request); canvas
 *    candidates have no URL and skip straight to Stage 2.
 *  Stage 2 (screenshot fallback): only when Stage 1 fails for any reason,
 *    `chrome.tabs.captureVisibleTab` cropped to the measured element rect,
 *    stitched by image-local coordinates when taller than the viewport
 *    (`screenshotWithScroll`, session-based so virtualized readers that
 *    remove/recreate elements mid-scroll are survived by strict
 *    re-identification). Serialized (it drives page scroll), cancellable
 *    via AbortSignal, always restores scroll. If both stages fail, the
 *    candidate keeps its ID/status and manual screenshot recovery
 *    (`ManualCapture`) is offered — no silent truncation, ever.
 * DOM is used only to detect/measure elements; canvas only processes
 * screenshots. Kept separate from UI components.
 *
 * Diagnostics: set `localStorage['koma:debug-capture']='1'` for dev-only
 * `[koma:capture]` logs (candidate id, stage, reason, dims, coverage).
 * Image contents are never logged.
 */
function captureDebug(message: string, data?: unknown) {
  try {
    if (localStorage.getItem('koma:debug-capture') === '1') {
      console.debug('[koma:capture]', message, data ?? '');
    }
  } catch { /* storage unavailable */ }
}
export const CAPTURE_VISIBILITY_EVENT = 'koma:capture-visibility';

const inFlightExtractions = new Map<string, Promise<Blob>>();

export function extractImage(candidate: CandidateRecord, signal?: AbortSignal): Promise<Blob> {
  const running = inFlightExtractions.get(candidate.id);
  if (running) return running; // dedupe concurrent duplicate operations
  const run = extractImageOnce(candidate, signal)
    .then(async ({ blob, method }) => {
      const info = await blobImageInfo(blob);
      const previous = imageStore.get(candidate.id)?.capturedUrl;
      const capturedUrl = URL.createObjectURL(blob);
      if (previous && previous !== capturedUrl && previous.startsWith('blob:')) URL.revokeObjectURL(previous);
      imageStore.patch(candidate.id, {
        capturedUrl,
        acquisitionMethod: method,
        ...(info
          ? { extractedWidth: info.width, extractedHeight: info.height, extractedMime: info.mime }
          : {}),
      });
      captureDebug('acquired', { candidateId: candidate.id, method, dims: info });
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

type AcquisitionMethod = 'primary' | 'screenshot';

async function extractImageOnce(
  candidate: CandidateRecord,
  signal?: AbortSignal,
): Promise<{ blob: Blob; method: AcquisitionMethod }> {
  if (signal?.aborted) throw new Error('Capture cancelled.');

  // --- Stage 1: primary Chrome Extension API extraction ---
  // The pre-existing background-fetch implementation. Validated by decode:
  // undecodable/empty/wrong-type results count as primary failures.
  const url = candidate.src;
  let primaryError: string;
  if (url.startsWith('data:') || url.startsWith('blob:')) {
    try {
      const blob = await (await fetch(url)).blob();
      const usable = await validateExtractedBlob(blob);
      captureDebug('primary ok (inline URL)', { candidateId: candidate.id, dims: usable });
      return { blob, method: 'primary' };
    } catch (e) {
      primaryError = msg(e);
    }
  } else if (url) {
    try {
      const blob = await fetchViaBackground(url);
      const usable = await validateExtractedBlob(blob);
      captureDebug('primary ok', { candidateId: candidate.id, dims: usable });
      return { blob, method: 'primary' };
    } catch (e) {
      primaryError = msg(e);
    }
  } else {
    primaryError = 'no URL to extract (canvas candidate)';
  }
  if (signal?.aborted) throw new Error('Capture cancelled.');
  captureDebug('primary failed, falling back to screenshot', { candidateId: candidate.id, reason: primaryError });
  imageStore.patch(candidate.id, { progressLabel: 'Primary extraction failed — trying screenshot capture…' });

  // --- Stage 2: automatic screenshot fallback (serialized session) ---
  // Screenshot-kind candidates already hold their captured blob (manual
  // Screenshot mode) and never reach here (callers short-circuit on blob).
  if (!candidate.element) {
    throw new Error(
      `Primary extraction failed (${primaryError}) and screenshot capture is unavailable: this candidate has no page element. ` +
      'Use Screenshot mode to capture it manually.',
    );
  }
  // A disconnected element is not fatal here: the capture session tries to
  // re-identify the re-rendered element by identity before giving up.
  try {
    const blob = await withScreenshotLock(() => screenshotWithScroll(candidate, signal));
    await validateExtractedBlob(blob);
    return { blob, method: 'screenshot' };
  } catch (e) {
    if (signal?.aborted) throw new Error('Capture cancelled.', { cause: e });
    throw new Error(
      `Primary extraction failed (${primaryError}); screenshot capture also failed: ${msg(e)} ` +
      'Use Manual capture on this image to capture its sections yourself.',
      { cause: e },
    );
  }
}

/** Stage-1/2 validation: usable size/type AND decodable dimensions. */
async function validateExtractedBlob(blob: Blob): Promise<{ width: number; height: number; mime: string }> {
  assertUsableBlob(blob);
  const info = await blobImageInfo(blob);
  if (!info) throw new Error('extracted data could not be decoded as an image (empty or corrupted)');
  return info;
}

/** Primary extraction via the background service worker (existing path). */
async function fetchViaBackground(url: string): Promise<Blob> {
  const resp = (await chrome.runtime.sendMessage({ type: 'koma:fetch-image', url })) as BackgroundResponse;
  if (!resp.ok) throw new Error(resp.error);
  if (!('dataUrl' in resp)) throw new Error('Unexpected response from background worker.');
  const blob = await (await fetch(resp.dataUrl)).blob();
  assertUsableBlob(blob);
  return blob;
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
  // Compare SHAPE (height/width), not absolute size: opening or hiding Koma's
  // panel, a lazy placeholder becoming the real bitmap, or a responsive reflow
  // all change the CSS size of the very same image, and the old absolute 4px
  // check rejected it immediately ("could not identify the image") before any
  // scrolling happened. Source identity above still keeps neighbouring pages apart.
  if (expected.kind !== 'canvas') {
    if (expected.widthCss > 0 && expected.heightCss > 0 && actual.widthCss > 0 && actual.heightCss > 0) {
      const a = expected.heightCss / expected.widthCss;
      const b = actual.heightCss / actual.widthCss;
      if (Math.abs(a - b) > 0.03 * a) return false;
    } else {
      if (expected.widthCss > 0 && actual.widthCss > 0 && Math.abs(actual.widthCss - expected.widthCss) > 4) return false;
      if (expected.heightCss > 0 && actual.heightCss > 0 && Math.abs(actual.heightCss - expected.heightCss) > 4) return false;
    }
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
  /** Last scroller that really moved the image; tried first next round. */
  scrollerIndex: number;
  /** `${index}:${direction}` pairs that did not move the image (per direction, so a scroller at its bottom can still scroll up). */
  blocked: Set<string>;
  /** Per-attempt movement log, included in capture errors for diagnosis. */
  diag: string[];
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
  // 'instant' overrides CSS `scroll-behavior: smooth`, which otherwise animates
  // the scroll and makes a measurement taken 150ms later look like "no movement".
  const top = getScrollTop(target) + dyCss;
  if (target) target.scrollTo({ top, behavior: 'instant' });
  else window.scrollTo({ top, left: window.scrollX, behavior: 'instant' });
}

/** Waits until a scroll position stops changing (bounded ~1s). */
async function settleScroll(target: HTMLElement | null): Promise<void> {
  let last = getScrollTop(target);
  for (let i = 0; i < 20; i++) {
    await sleep(50);
    const now = getScrollTop(target);
    if (i >= 1 && Math.abs(now - last) < 0.5) return;
    last = now;
  }
}

function scrollerLabel(t: HTMLElement | null): string {
  if (!t) return 'window';
  return `${t.tagName.toLowerCase()}${t.id ? `#${t.id}` : ''}${typeof t.className === 'string' && t.className ? `.${t.className.trim().split(/\s+/)[0]}` : ''}`;
}

/**
 * Scroll one step on a candidate scroller that ACTUALLY moves THE IMAGE.
 * Both signals are measured, never assumed: the scroller's own position and
 * the image's on-screen top. A scroller that moves but leaves the image where
 * it was (an unrelated pane) is reverted and skipped. A scroller that cannot
 * move in one direction stays usable in the other (the old code marked it
 * exhausted forever, so a failed upward alignment broke every later
 * downward step). Every attempt is logged in `session.diag`.
 */
async function scrollStep(session: CaptureSession, dyCss: number): Promise<boolean> {
  const dir = dyCss < 0 ? 'up' : 'down';
  const imageTop = () => (session.element?.isConnected ? session.element.getBoundingClientRect().top : null);
  const order = [session.scrollerIndex, ...session.scrollers.map((_, i) => i).filter((i) => i !== session.scrollerIndex)];
  for (const i of order) {
    if (i >= session.scrollers.length || session.blocked.has(`${i}:${dir}`)) continue;
    const target = session.scrollers[i];
    const before = getScrollTop(target);
    const topBefore = imageTop();
    applyScroll(target, dyCss);
    await settleScroll(target);
    const after = getScrollTop(target);
    const topAfter = imageTop();
    const scrolled = Math.abs(after - before) >= 1;
    const imageMoved = topBefore === null || topAfter === null || Math.abs(topAfter - topBefore) >= 1;
    session.diag.push(
      `${scrollerLabel(target)} ${dir}: scroll ${Math.round(before)}->${Math.round(after)}` +
      (topBefore !== null && topAfter !== null ? `, image top ${Math.round(topBefore)}->${Math.round(topAfter)}` : ''),
    );
    if (scrolled && imageMoved) {
      session.scrollerIndex = i;
      return true;
    }
    if (scrolled) applyScroll(target, before - after); // moved something unrelated: put it back
    session.blocked.add(`${i}:${dir}`);
  }
  return false;
}

/**
 * Part of `el` that is really on screen: the viewport AND every clipping
 * ancestor (overflow != visible). A reader pane smaller than the viewport
 * would otherwise let the crop include header/footer pixels that are not
 * image, and coverage would be counted for rows that were never captured.
 */
export function visibleRectOf(el: HTMLElement): VisibleRect | null {
  const v = intersectViewport(el.getBoundingClientRect());
  if (!v) return null;
  let left = v.x, top = v.y, right = v.x + v.width, bottom = v.y + v.height;
  for (let n = el.parentElement, depth = 0; n && depth < 32; n = n.parentElement, depth++) {
    const st = window.getComputedStyle(n);
    // <html>/<body> overflow propagates to the viewport; their boxes do not clip.
    if (n === document.body || n === document.documentElement) continue;
    if (st.overflowX === 'visible' && st.overflowY === 'visible') continue;
    const r = n.getBoundingClientRect();
    left = Math.max(left, r.left); top = Math.max(top, r.top);
    right = Math.min(right, r.right); bottom = Math.min(bottom, r.bottom);
  }
  return right - left < 1 || bottom - top < 1 ? null : { x: left, y: top, width: right - left, height: bottom - top };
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
  const expectedDesc = `${session.identity.src.slice(-60) || session.identity.kind} (${Math.round(session.identity.widthCss)}x${Math.round(session.identity.heightCss)})`;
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
  const sameSrc = session.identity.src
    ? [...document.querySelectorAll('img')].filter((i) => resolveImgSrc(i).src === session.identity.src || i.currentSrc === session.identity.src)
    : [];
  throw new Error(
    `Capture could not identify the selected image after it was scrolled into view: looking for ${expectedDesc}; ` +
    `${bound ? (bound.isConnected ? `the bound element now has source ...${identityOf(bound).src.slice(-60)} at ${Math.round(bound.clientWidth)}x${Math.round(bound.clientHeight)}` : 'the bound element was removed') : 'no bound element'}; ` +
    `${sameSrc.length} image(s) on the page have that source. Refusing to guess, to avoid capturing the wrong page. Rescan and retry, or use Screenshot mode.`,
  );
}

/**
 * Re-identify the element currently rendering a candidate (manual capture
 * recovery): builds a throwaway session identity from the candidate and
 * resolves it against the live DOM with the same strict matching and
 * bounded stabilization as automatic capture.
 */
export async function resolveCandidateElementForCapture(
  candidate: CandidateRecord,
  signal?: AbortSignal,
): Promise<HTMLElement> {
  const session: CaptureSession = {
    candidateId: candidate.id,
    identity: identityFromCandidate(candidate),
    element: candidate.element,
    expectedHeightCss: candidate.element?.clientHeight || candidate.height || 0,
    scrollers: [],
    scrollerIndex: 0,
    blocked: new Set(),
    diag: [],
    savedScrolls: [],
  };
  return resolveSessionElement(session, signal);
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
    { candidateId: candidate.id, identity, element: null, expectedHeightCss: 0, scrollers: [], scrollerIndex: 0, blocked: new Set(), diag: [], savedScrolls: [] },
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
    blocked: new Set(),
    diag: [],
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
    if (rect.width > window.innerWidth + 2) {
      // Vertical stitching would silently crop the sides — refuse instead.
      throw new Error(
        `Image (${Math.round(rect.width)}px wide) is wider than the viewport (${window.innerWidth}px) and cannot be captured completely by vertical screenshot stitching. ` +
        'Zoom the browser/page out, or use Screenshot mode.',
      );
    }
    const visible = visibleRectOf(el);
    // Entirely visible (not clipped by viewport or a reader pane): single crop.
    if (visible && visible.height >= rect.height - 1 && visible.width >= rect.width - 1) {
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

export interface Slice {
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
  let alignAttempts = 0;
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

      const visible = visibleRectOf(el);
      let capturedNew = false;
      if (visible) {
        const topRelCss = visible.y - rect.y;
        const bottomRelCss = topRelCss + visible.height;
        // The first slice must start at row 0. Before, a hidden top edge (sticky
        // header, failed scroll-up) was silently accepted and the stitched image
        // started mid-page while being reported as complete.
        if (coveredBottomCss === 0 && !firstSliceStartsAtTop(topRelCss)) {
          if (++alignAttempts > 6 || !(await scrollStep(session, -topRelCss))) {
            throw new Error(
              `Capture could not bring the top of the image into view (${Math.round(topRelCss)}px of its top stay hidden). ` +
              `${diagText(session)} Scroll to the top of the image or use Screenshot mode.`,
            );
          }
          await sleep(200);
          continue;
        }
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
          `Capture stopped at ${Math.round(coveredBottomCss)} of ${Math.round(totalHeightCss)}px: no scroller could move the image further. ` +
          `${diagText(session)} Scroll the image manually, or use Screenshot mode to capture the visible section.`,
        );
      }
      if (noProgressRounds >= 3) {
        throw new Error(
          'Capture could not safely continue: scrolling moved the reader but the captured area did not advance ' +
          `(covered ${Math.round(coveredBottomCss)} of ${Math.round(totalHeightCss)}px). ${diagText(session)} No complete image was produced; use Screenshot mode for manual capture.`,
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
    return await stitchScreenshotSlices(slices);
  } finally {
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
  }
}

/**
 * Stitch captured sections (each already trimmed to its new contribution)
 * into one image at the slices' screenshot scale. Shared by automatic
 * tall capture and manual section capture so both produce the same
 * output format/dimensions for the translation workflow.
 */
export async function stitchScreenshotSlices(slices: Slice[]): Promise<Blob> {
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
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Tall screenshot stitch failed.'))), 'image/jpeg', 0.92),
  );
}

function diagText(session: CaptureSession): string {
  const tail = session.diag.slice(-4).join('; ');
  const info = `viewport ${window.innerWidth}x${window.innerHeight}, ${session.scrollers.length} scroller candidate(s).`;
  console.debug('[koma] capture diagnostics', { diag: session.diag, scrollers: session.scrollers.map(scrollerLabel) });
  return `[${info}${tail ? ` Last attempts: ${tail}.` : ' No scroll attempts recorded.'}]`;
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
