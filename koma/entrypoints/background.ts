import type { BackgroundRequest, BackgroundResponse } from '~/types/messages';

const MAX_BYTES = 25 * 1024 * 1024;

/**
 * Background service worker. Kept deliberately small:
 * - cross-origin image fetch (host_permissions) for extraction/download
 * - visible-tab screenshot capture for protected images
 * - downloads
 * It never sees translation/auth secrets.
 */
export default defineBackground(() => {
  chrome.runtime.onMessage.addListener((req: BackgroundRequest, _sender, sendResponse) => {
    void handle(req).then(sendResponse).catch((e) =>
      sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) } satisfies BackgroundResponse),
    );
    return true; // async response
  });
});

async function handle(req: BackgroundRequest): Promise<BackgroundResponse> {
  switch (req.type) {
    case 'koma:fetch-image': {
      const blob = await fetchImageBlob(req.url);
      return { ok: true, dataUrl: await blobToDataUrl(blob) };
    }
    case 'koma:capture-visible': {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active tab to capture.');
      // The full visible-tab screenshot stays inside the extension: the
      // content script crops the element's visible area before any upload.
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId!, { format: 'jpeg', quality: 90 });
      return { ok: true, dataUrl };
    }
    case 'koma:download': {
      const id = await chrome.downloads.download({ url: req.dataUrl, filename: req.filename, saveAs: true });
      if (id === undefined) throw new Error('Download was cancelled.');
      return { ok: true, saved: true };
    }
  }
}

async function fetchImageBlob(url: string): Promise<Blob> {
  for (const credentials of ['include', 'omit'] as RequestCredentials[]) {
    try {
      const res = await fetch(url, { credentials, referrerPolicy: 'no-referrer' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_BYTES) throw new Error('Image exceeds 25 MB limit.');
      const blob = await res.blob();
      if (!blob.type.startsWith('image/')) throw new Error(`Not an image (${blob.type || 'unknown'}).`);
      return blob;
    } catch (e) {
      if (credentials === 'omit') throw e;
    }
  }
  throw new Error('Fetch failed.');
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(new Error('Could not encode image.'));
    r.readAsDataURL(blob);
  });
}

