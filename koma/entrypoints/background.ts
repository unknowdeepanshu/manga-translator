import type { BackgroundRequest, BackgroundResponse } from '~/types/messages';
import { getApiBase } from '~/services/api-config';
import { readBlobLimited } from '~/utils/limited-blob';

const MAX_BYTES = 25 * 1024 * 1024;

/**
 * Background service worker. Kept deliberately small:
 * - primary image extraction fetch (`koma:fetch-image`, host_permissions)
 *   — the pre-existing Stage 1 mechanism; screenshot capture is Stage 2.
 * - visible-tab screenshot capture (`chrome.tabs.captureVisibleTab`); the
 *   full screenshot stays inside the extension and the content script
 *   crops it before any upload.
 * - backend API requests proxied from the in-page panel: content-script
 *   fetches carry the PAGE origin (rejected by the backend's CORS policy),
 *   while service-worker fetches carry the chrome-extension:// origin the
 *   backend allows — so panel/translation calls are relayed through here.
 * - downloads
 * It never sees translation/auth secrets beyond the caller's bearer token.
 */
export default defineBackground(() => {
  chrome.runtime.onMessage.addListener((req: BackgroundRequest, sender, sendResponse) => {
    void handle(req, sender.tab?.id).then(sendResponse).catch((e) =>
      sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) } satisfies BackgroundResponse),
    );
    return true; // async response
  });
});

async function handle(req: BackgroundRequest, senderTabId?: number): Promise<BackgroundResponse> {
  switch (req.type) {
    case 'koma:fetch-image': {
      const blob = await fetchImageBlob(req.url);
      return { ok: true, dataUrl: await blobToDataUrl(blob) };
    }
    case 'koma:capture-visible': {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active tab to capture.');
      if (senderTabId !== undefined && tab.id !== senderTabId) {
        throw new Error('Screenshot tab is no longer active (the tab changed during capture); retry the capture.');
      }
      // The full visible-tab screenshot stays inside the extension: the
      // content script crops the element's visible area before any upload.
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId!, { format: 'jpeg', quality: 90 });
        return { ok: true, dataUrl };
      } catch (e) {
        // Chrome blocks capture on some pages (Web Store, chrome://, some
        // permission-restricted tabs). Surface that plainly; never bypass.
        throw new Error(
          `Screenshot capture is blocked in this tab by Chrome (activeTab/capture restriction). ` +
          `Open the chapter in a normal tab and retry. (${e instanceof Error ? e.message : String(e)})`,
          { cause: e },
        );
      }
    }
    case 'koma:download': {
      const id = await chrome.downloads.download({ url: req.dataUrl, filename: req.filename, saveAs: true });
      if (id === undefined) throw new Error('Download was cancelled.');
      return { ok: true, saved: true };
    }
    case 'koma:api-request': {
      const base = await getApiBase();
      const headers = new Headers(req.headers);
      const init: RequestInit = {
        method: req.method,
        headers,
        signal: AbortSignal.timeout(req.timeoutMs ?? 120_000),
      };
      if (req.jsonBody !== undefined) {
        if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
        init.body = JSON.stringify(req.jsonBody);
      } else if (req.files?.length) {
        const form = new FormData();
        for (const [key, value] of Object.entries(req.formFields ?? {})) form.append(key, value);
        for (const file of req.files) {
          form.append(file.field, new Blob([base64ToBytes(file.dataBase64)], { type: file.contentType }), file.filename);
        }
        init.body = form;
      }
      const res = await fetch(`${base}${req.path}`, init);
      if (req.binary) {
        return { ok: true, status: res.status, dataUrl: await blobToDataUrl(await res.blob()) };
      }
      const data = (await res.json().catch(() => null)) as unknown;
      return { ok: true, status: res.status, data };
    }
  }
}

function base64ToBytes(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function fetchImageBlob(url: string): Promise<Blob> {
  // Stage 1 (primary extraction): exactly one request per extraction (no
  // credential-mode retry against the site). `include` lets same-site
  // chapter images load as the browser would; host_permissions make the
  // response readable. Failures (HTTP errors, non-image bodies, oversize)
  // propagate so the caller can fall back to screenshot capture — access
  // controls are never bypassed or spoofed, and no other method follows.
  const res = await fetch(url, { credentials: 'include', referrerPolicy: 'no-referrer' });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching image`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > MAX_BYTES) throw new Error('Image exceeds 25 MB limit.');
  // Content-Length is often absent (chunked/gzip): enforce the same cap
  // on the streamed body instead of buffering an unbounded blob first.
  const blob = await readBlobLimited(res, MAX_BYTES);
  const type = blob.type || res.headers.get('content-type') || '';
  if (!type.startsWith('image/')) throw new Error(`Not an image (${type || 'unknown'}).`);
  return blob;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(new Error('Could not encode image.'));
    r.readAsDataURL(blob);
  });
}

