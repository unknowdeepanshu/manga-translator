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
 */
export class ImageDetector {
  private observer: MutationObserver | null = null;
  private bodyObserver: MutationObserver | null = null;
  private observedBody: HTMLElement | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending = new Set<HTMLElement>();

  start() {
    if (document.body) this.scan(document.body);
    this.observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes.forEach((n) => {
          if (n instanceof HTMLElement) this.queue(n);
        });
        if (m.type === 'attributes' && m.target instanceof HTMLElement) {
          if (m.attributeName === 'src' || m.attributeName === 'srcset' || m.attributeName === 'style' || m.attributeName === 'class') {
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
  }

  private queue(el: HTMLElement) {
    this.pending.add(el);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const roots = [...this.pending];
      this.pending.clear();
      roots.forEach((r) => this.scan(r, false));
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
      imageStore.add({ element: el, kind, src, width: w, height: h });
    };

    const imgs = scope.querySelectorAll('img');
    imgs.forEach((img) => {
      const el = img as HTMLImageElement;
      const src = el.currentSrc || el.src || el.dataset.src || '';
      const w = el.naturalWidth || el.clientWidth;
      const h = el.naturalHeight || el.clientHeight;
      // Skip our own overlay/badge imagery if any.
      if (el.closest('[data-koma-ui]')) return;
      consider(el, 'img', src, w, h, '');
      el.addEventListener('load', () => {
        const s2 = el.currentSrc || el.src;
        if (s2 && !imageStore.has(el, s2)) this.scan(el.parentElement ?? document.body, false);
      }, { once: true });
    });

    const canvases = scope.querySelectorAll('canvas');
    canvases.forEach((c) => {
      const el = c as HTMLCanvasElement;
      consider(el, 'canvas', '', el.width, el.height, 'canvas');
    });

    // Background-image pages (only elements with a real URL and comic size).
    const all = scope.querySelectorAll<HTMLElement>('div, section, article, figure, a, span');
    all.forEach((el) => {
      if (el.closest('[data-koma-ui]')) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 300 || rect.height < 300) return;
      const url = bgUrl(el);
      if (!url) return;
      // Avoid registering containers that merely wrap a single <img> page.
      if (el.querySelectorAll('img').length === 1 && rect.width <= (el.querySelector('img')?.clientWidth ?? 0) + 4) return;
      consider(el, 'background', url, Math.round(rect.width), Math.round(rect.height), '');
    });

    if (includeRoot && root instanceof HTMLElement) {
      if (root.querySelectorAll('img').length === 0 && root.tagName === 'IMG') {
        // handled above via querySelectorAll on parent scope misses root itself
      }
    }
  }
}
