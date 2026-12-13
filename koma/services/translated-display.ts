import { imageStore, type CandidateRecord } from '~/stores/image-store';

/**
 * Shows/hides translated images in place on the page.
 * Originals are always retained (element.src / dataset attributes) so the
 * user can restore them. Layout is preserved: we only swap the source.
 */
const ORIGINAL_SRC = 'data-koma-original-src';
const ORIGINAL_BG = 'data-koma-original-bg';
const WRAPPER = 'data-koma-wrapper';
const OVERLAY = 'data-koma-overlay';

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
  if (c.kind !== 'img' || !c.element) return;
  removeOverlay(c);
  if (c.showingOriginal || !c.regions?.length) return;
  const img = c.element as HTMLImageElement;
  let wrap = img.parentElement;
  if (!wrap || wrap.getAttribute(WRAPPER) !== '1') {
    wrap = document.createElement('span');
    wrap.setAttribute(WRAPPER, '1');
    wrap.style.cssText = 'position:relative;display:inline-block;line-height:0;';
    img.after(wrap);
    wrap.appendChild(img);
  }
  const scaleX = img.clientWidth / Math.max(1, c.naturalWidth);
  const scaleY = img.clientHeight / Math.max(1, c.naturalHeight);
  const overlay = document.createElement('div');
  overlay.setAttribute(OVERLAY, '1');
  overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
  for (const r of c.regions) {
    const d = document.createElement('div');
    d.textContent = r.text;
    d.title = 'Edit in Koma panel';
    d.style.cssText = [
      'position:absolute', 'pointer-events:auto', 'cursor:pointer',
      'display:flex', 'align-items:center', 'justify-content:center',
      'text-align:center', 'font-family:inherit', 'line-height:1.15',
      'color:#242321', 'padding:2px', 'overflow:hidden', 'word-break:break-word',
      `left:${r.x * scaleX}px`, `top:${r.y * scaleY}px`,
      `width:${r.width * scaleX}px`, `height:${r.height * scaleY}px`,
      `font-size:${r.fontSize * scaleX}px`,
      ...(r.fontFamily ? [`font-family:${r.fontFamily}`] : []),
    ].join(';');
    overlay.appendChild(d);
  }
  wrap.appendChild(overlay);
}

function removeOverlay(c: CandidateRecord) {
  const parent = c.element?.parentElement;
  const overlay = parent?.querySelector?.(`[${OVERLAY}="1"]`);
  overlay?.remove();
}
