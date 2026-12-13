/** Messages between content script and the MV3 background service worker. */
export type BackgroundRequest =
  | { type: 'koma:fetch-image'; url: string }
  | { type: 'koma:capture-visible'; rect: { x: number; y: number; width: number; height: number } }
  | { type: 'koma:download'; dataUrl: string; filename: string };

export type BackgroundResponse =
  | { ok: true; dataUrl: string }
  | { ok: true; saved: true }
  | { ok: false; error: string };
