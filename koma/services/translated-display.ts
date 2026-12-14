import { imageStore, type CandidateRecord } from '~/stores/image-store';
import type { TextRegion } from '~/types/image';

/**
 * Shows/hides translated images in place on the page.
 * Originals are always retained (element.src / dataset attributes) so the
 * user can restore them. Layout is preserved: we only swap the source.
 */
const ORIGINAL_SRC = 'data-koma-original-src';
const ORIGINAL_BG = 'data-koma-original-bg';
const WRAPPER = 'data-koma-wrapper';
const OVERLAY = 'data-koma-overlay';

export const EDIT_REGION_EVENT = 'koma:edit-region';

export interface EditRegionEventDetail {
  candidateId: string;
  regionId: string;
}

export function applyTranslation(c: CandidateRecord, translatedUrl: string) {
  imageStore.patch(c.id, { translatedUrl, showingOriginal: false });
  if (c.kind === 'screenshot' || !c.element) return; // no page element to swap
  const el = c.element;
  if (c.kind === 'img') {
    const img = el as HTMLImageElement;
    if (!img.getAttribute(ORIGINAL_SRC)) img.setAttribute(ORIGINAL_SRC, img.currentSrc || img.src);
    img.src = translatedUrl;
  } else if (c.kind === 'background') {
    if (!el.getAttribute(ORIGINAL_BG)) el.setAttribute(ORIGINAL_BG, el.style.backgroundImage);
    el.style.backgroundImage = `url("${translatedUrl}")`;
  } else if (c.kind === 'canvas') {
    let proxy = el.nextElementSibling as HTMLImageElement | null;
    if (!proxy || proxy.dataset.komaProxy !== '1') {
      proxy = document.createElement('img');
      proxy.dataset.komaProxy = '1';
      proxy.style.cssText = (el as HTMLElement).getAttribute('style') ?? '';
      proxy.style.width = `${el.clientWidth}px`;
      proxy.style.height = `${el.clientHeight}px`;
      el.after(proxy);
    }
    proxy.src = translatedUrl;
    (el as HTMLElement).style.display = 'none';
  }
  renderRegionOverlay(c);
}

export function setShowingOriginal(c: CandidateRecord, original: boolean) {
  imageStore.patch(c.id, { showingOriginal: original });
  if (c.kind === 'screenshot' || !c.element) return; // preview toggle handled by UI state
  const el = c.element;
  if (c.kind === 'img') {
    const img = el as HTMLImageElement;
    img.src = original ? (img.getAttribute(ORIGINAL_SRC) ?? img.src) : (c.translatedUrl ?? img.src);
  } else if (c.kind === 'background') {
    el.style.backgroundImage = original ? (el.getAttribute(ORIGINAL_BG) ?? '') : `url("${c.translatedUrl}")`;
  } else if (c.kind === 'canvas') {
    const proxy = el.nextElementSibling as HTMLImageElement | null;
    (el as HTMLElement).style.display = original ? '' : 'none';
    if (proxy?.dataset.komaProxy === '1') proxy.style.display = original ? 'none' : '';
  }
  renderRegionOverlay(c);
}

/** Renders editable backend text regions over a translated <img>. */
export function renderRegionOverlay(c: CandidateRecord) {
  if (!c.element || c.kind === 'screenshot') return;
  removeOverlay(c);
  if (c.showingOriginal || !c.regions?.length) return;
  const img = imageForOverlay(c);
  if (!img) return;
  const scaleX = img.clientWidth / Math.max(1, c.naturalWidth);
  const scaleY = img.clientHeight / Math.max(1, c.naturalHeight);
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) return;

  const host = wrapImage(img);
  const overlay = document.createElement('div');
  overlay.setAttribute(OVERLAY, '1');
  overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;';
  for (const r of c.regions) {
    if (r.hidden || r.enabled === false || !r.text.trim()) continue;
    const d = document.createElement('div');
    d.textContent = r.text;
    d.title = r.originalText ? `Original: ${r.originalText}\nClick to edit in Koma` : 'Click to edit in Koma';
    d.dataset.komaRegionId = r.id;
    d.style.cssText = cssForRegion(r, scaleX, scaleY);
    d.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      window.dispatchEvent(new CustomEvent<EditRegionEventDetail>(EDIT_REGION_EVENT, {
        detail: { candidateId: c.id, regionId: r.id },
      }));
    });
    overlay.appendChild(d);
  }
  if (overlay.childElementCount) host.appendChild(overlay);
}

/** CSS applied to both page overlays and the panel preview. */
export function cssForRegion(r: TextRegion, scaleX: number, scaleY: number): string {
  const vertical = r.direction === 'vertical';
  const left = (r.x + (r.offsetX ?? 0)) * scaleX;
  const top = (r.y + (r.offsetY ?? 0)) * scaleY;
  const width = r.width * scaleX;
  const height = r.height * scaleY;
  return [
    'position:absolute',
    'pointer-events:auto',
    'cursor:pointer',
    'display:flex',
    vertical ? 'flex-direction:column' : 'flex-direction:row',
    'align-items:center',
    'justify-content:center',
    'text-align:' + (r.textAlign ?? 'center'),
    'font-family:' + cssFontFamily(r.fontFamily),
    'line-height:' + (r.lineHeight ?? 1.3),
    'color:' + (r.color || '#242321'),
    'padding:1px',
    'overflow:hidden',
    'word-break:break-word',
    'overflow-wrap:anywhere',
    'white-space:pre-wrap',
    'box-sizing:border-box',
    vertical ? 'writing-mode:vertical-rl;text-orientation:upright' : 'writing-mode:horizontal-tb',
    `left:${left}px`,
    `top:${top}px`,
    `width:${Math.max(2, width)}px`,
    `height:${Math.max(2, height)}px`,
    `font-size:${Math.max(6, r.fontSize * Math.max(0.4, Math.min(scaleX, scaleY)))}px`,
  ].join(';');
}

function cssFontFamily(fontFamily?: string): string {
  if (!fontFamily) return 'inherit';
  // Backend values may already be a full stack ("Arial, sans-serif").
  if (fontFamily.includes(',')) return fontFamily;
  return `"${fontFamily}", sans-serif`;
}

function imageForOverlay(c: CandidateRecord): HTMLImageElement | null {
  if (c.kind === 'img') return c.element as HTMLImageElement;
  if (c.kind === 'canvas') {
    const proxy = c.element?.nextElementSibling as HTMLImageElement | null;
    return proxy?.dataset.komaProxy === '1' ? proxy : null;
  }
  return null;
}

function wrapImage(img: HTMLImageElement): HTMLElement {
  const existing = img.parentElement;
  if (existing?.getAttribute(WRAPPER) === '1') return existing;
  const wrap = document.createElement('span');
  wrap.setAttribute(WRAPPER, '1');
  wrap.style.cssText = 'position:relative;display:inline-block;line-height:0;max-width:100%;';
  img.after(wrap);
  wrap.appendChild(img);
  return wrap;
}

function removeOverlay(c: CandidateRecord) {
  const img = imageForOverlay(c);
  const parent = img?.parentElement;
  if (!parent || parent.getAttribute(WRAPPER) !== '1') return;
  parent.querySelector(`[${OVERLAY}="1"]`)?.remove();
}
