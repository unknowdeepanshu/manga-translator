import { imageStore } from '~/stores/image-store';
import { scoreImage, MIN_SCORE } from '~/utils/image-scoring';
import type { ImageKind } from '~/types/image';

const BG_RE = /url\(["']?(.*?)["']?\)/;

/** Lazy-loading attributes used by reading sites to defer the real URL. */
const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-hi-res-src'];

/** True for empty/data-URI/tiny-bitmap placeholder sources (lazy sites often
 *  park a 1x1 transparent GIF in `src` until the real page scrolls in). */
function looksLikePlaceholder(el: HTMLImageElement, src: string): boolean {
  if (!src || src.startsWith('data:')) return true;
  return el.naturalWidth > 0 && el.naturalWidth <= 2 && el.clientWidth >= 280;
}

/** Largest srcset candidate by width (then density) descriptor. */
function bestSrcsetUrl(el: HTMLImageElement): string {
  let best = '';
  let bestScore = -1;
  for (const entry of (el.srcset || '').split(',')) {
    const parts = entry.trim().split(/\s+/).filter(Boolean);
    const url = parts[0] ?? '';
    if (!url || url.startsWith('data:')) continue;
    const desc = parts[1] ?? '';
    const w = /^(\d+)w$/.exec(desc);
    const x = /^([\d.]+)x$/.exec(desc);
    const score = w ? Number(w[1]) : x ? Number(x[1]) * 1000 : 0;
    if (score > bestScore) { bestScore = score; best = url; }
  }
  return best;
}

/**
 * Resolve the URL to extract for an <img>. A real loaded `currentSrc` wins
 * (its natural size matches the registered dimensions, which the overlay
 * scaling relies on). Only when the current source is a placeholder do we
 * fall back to lazy attributes / the largest srcset candidate.
 */
export function resolveImgSrc(el: HTMLImageElement): { src: string; placeholder: boolean } {
  const current = el.currentSrc || el.src || '';
  if (current && !looksLikePlaceholder(el, current)) return { src: current, placeholder: false };
  const lazy = LAZY_ATTRS.map((a) => el.getAttribute(a) ?? '').find(Boolean);
  const srcset = bestSrcsetUrl(el);
  return { src: lazy || srcset || current, placeholder: !lazy && !srcset };
}

export function bgUrl(el: HTMLElement): string {
  const bg = getComputedStyle(el).backgroundImage;
  if (!bg || bg === 'none') return '';
  const m = bg.match(BG_RE);
  const url = m?.[1] ?? '';
  return url.startsWith('data:') ? '' : url;
}

/**
 * Finds comic-image candidates in the page. Incremental: full scan on
 * Auto Detect, and a MutationObserver-driven incremental scan afterwards
 * so lazy-loaded / infinite-scroll images appear without rescanning all.
 *
 * The incremental path queues the exact mutated node, and scan() must
 * therefore consider the root itself — querySelectorAll() only returns
 * descendants, which previously made every dynamically inserted (or
 * attribute-changed) <img>/<canvas> invisible.
 */
export class ImageDetector {
  private observer: MutationObserver | null = null;
  private bodyObserver: MutationObserver | null = null;
  private observedBody: HTMLElement | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending = new Set<HTMLElement>();
  /** Elements that already have a `load` listener (added once per element). */
  private loadWatched = new WeakSet<HTMLImageElement>();

  start() {
    if (document.body) this.scan(document.body);
    this.observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes.forEach((n) => {
          if (n instanceof HTMLElement) this.queue(n);
        });
        if (m.type === 'attributes' && m.target instanceof HTMLElement) {
          if (
            m.attributeName === 'src' || m.attributeName === 'srcset' ||
            m.attributeName === 'style' || m.attributeName === 'class' ||
            (m.attributeName && LAZY_ATTRS.includes(m.attributeName))
          ) {
            this.queue(m.target);
          }
        }
      }
      imageStore.pruneDetached();
    });
    this.attachBody();
    // SPA shells occasionally replace <body> outright, which silently kills
    // an observer bound to the old element. Watch only direct <html>/<document>
    // children so this stays cheap, then reattach to the new body.
    this.bodyObserver = new MutationObserver(() => this.attachBody());
    this.bodyObserver.observe(document, { childList: true });
    this.bodyObserver.observe(document.documentElement, { childList: true });
  }

  private attachBody() {
    const body = document.body;
    if (!body || body === this.observedBody) return;
    this.observedBody = body;
    this.observer?.disconnect();
    this.observer?.observe(body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['src', 'srcset', 'style', 'class', ...LAZY_ATTRS],
    });
    this.scan(body);
  }

  stop() {
    this.observer?.disconnect();
    this.observer = null;
    this.bodyObserver?.disconnect();
    this.bodyObserver = null;
    this.observedBody = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
  }

  private queue(el: HTMLElement) {
    this.pending.add(el);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      const roots = [...this.pending];
      this.pending.clear();
      // includeRoot=true: queued nodes are leaf candidates themselves
      // (an inserted <img>, or an <img> whose src just changed).
      roots.forEach((r) => this.scan(r, true));
      imageStore.pruneDetached();
    }, 250);
  }

  /** Auto Detect / Rescan. Existing records (and selections) are preserved. */
  scan(root: HTMLElement | Document = document.body, includeRoot = true) {
    const scope: ParentNode = root;
    const consider = (el: HTMLElement, kind: ImageKind, src: string, w: number, h: number, scoreExtra: string) => {
      const score = scoreImage({
        width: w, height: h, src: `${src} ${scoreExtra}`,
        alt: el.getAttribute('alt') ?? '',
        cls: el.className?.toString?.() ?? '',
        id: el.id,
      });
      if (score < MIN_SCORE) return;
      // imageStore.add() dedupes by element and, for an existing record,
      // refreshes src + measurements while keeping the user's selection.
      imageStore.add({ element: el, kind, src, width: w, height: h });
    };

    const considerImg = (raw: Element) => {
      const el = raw as HTMLImageElement;
      if (el.closest('[data-koma-ui]')) return;
      const { src, placeholder } = resolveImgSrc(el);
      // Placeholder bitmaps have meaningless natural size; use the display
      // box so scoring can still admit the (lazy) candidate. When the real
      // bitmap loads, watchLoad re-considers and refreshes the dimensions.
      const w = placeholder ? el.clientWidth : el.naturalWidth || el.clientWidth;
      const h = placeholder ? el.clientHeight : el.naturalHeight || el.clientHeight;
      consider(el, 'img', src, w, h, '');
      this.watchLoad(el, considerImg);
    };

    const considerCanvas = (raw: Element) => {
      const el = raw as HTMLCanvasElement;
      if (el.closest('[data-koma-ui]')) return;
      consider(el, 'canvas', '', el.width, el.height, 'canvas');
    };

    const considerBackground = (el: HTMLElement) => {
      if (el.closest('[data-koma-ui]')) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 300 || rect.height < 300) return;
      const url = bgUrl(el);
      if (!url) return;
      // Avoid registering containers that merely wrap a single <img> page.
      if (el.querySelectorAll('img').length === 1 && rect.width <= (el.querySelector('img')?.clientWidth ?? 0) + 4) return;
      consider(el, 'background', url, Math.round(rect.width), Math.round(rect.height), '');
    };

    // The root itself: querySelectorAll below only sees descendants, so an
    // incrementally queued <img>/<canvas>/background element was missed
    // entirely before this.
    if (includeRoot && root instanceof HTMLElement) {
      if (root.tagName === 'IMG') considerImg(root);
      else if (root.tagName === 'CANVAS') considerCanvas(root);
      else if (['DIV', 'SECTION', 'ARTICLE', 'FIGURE', 'A', 'SPAN'].includes(root.tagName)) {
        considerBackground(root);
      }
    }

    scope.querySelectorAll('img').forEach(considerImg);
    scope.querySelectorAll('canvas').forEach(considerCanvas);

    // Background-image pages (only elements with a real URL and comic size).
    scope.querySelectorAll<HTMLElement>('div, section, article, figure, a, span')
      .forEach(considerBackground);
  }

  /**
   * One `load` listener per element (previously every scan added another).
   * Fires when a lazy image's real bitmap arrives, then re-considers that
   * exact element so src/natural size refresh in the store.
   */
  private watchLoad(el: HTMLImageElement, reconsider: (el: HTMLImageElement) => void) {
    if (this.loadWatched.has(el)) return;
    this.loadWatched.add(el);
    el.addEventListener('load', () => {
      this.loadWatched.delete(el);
      if (el.isConnected) reconsider(el);
    }, { once: true });
  }
}
