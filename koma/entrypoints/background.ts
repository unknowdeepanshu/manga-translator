import type { BackgroundRequest, BackgroundResponse } from '~/types/messages';
import { getApiBase } from '~/services/api-config';

/**
 * Background service worker. Kept deliberately small:
 * - visible-tab screenshot capture (`chrome.tabs.captureVisibleTab`) — the
 *   ONLY image-capture mechanism; the full screenshot stays inside the
 *   extension and the content script crops it before any upload.
 * - backend API requests proxied from the in-page panel: content-script
 *   fetches carry the PAGE origin (rejected by the backend's CORS policy),
 *   while service-worker fetches carry the chrome-extension:// origin the
 *   backend allows — so panel/translation calls are relayed through here.
 * - downloads
 * It never sees translation/auth secrets beyond the caller's bearer token,
 * and it never fetches website image URLs.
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

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(new Error('Could not encode image.'));
    r.readAsDataURL(blob);
  });
}

