import { imageStore } from '~/stores/image-store';
import { scoreImage, MIN_SCORE } from '~/utils/image-scoring';
import type { ImageKind } from '~/types/image';

const BG_RE = /url\(["']?(.*?)["']?\)/;

function bgUrl(el: HTMLElement): string {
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
            m.attributeName === 'data-src'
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
      attributeFilter: ['src', 'srcset', 'style', 'class', 'data-src'],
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
      const src = el.currentSrc || el.src || el.dataset.src || '';
      const w = el.naturalWidth || el.clientWidth;
      const h = el.naturalHeight || el.clientHeight;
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
