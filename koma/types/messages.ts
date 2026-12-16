/** Messages between content script and the MV3 background service worker. */
export type BackgroundApiFile = {
  field: string;
  filename: string;
  contentType: string;
  /** Base64-encoded file bytes (FormData cannot cross the message boundary). */
  dataBase64: string;
};

export type BackgroundRequest =
  | { type: 'koma:fetch-image'; url: string }
  | { type: 'koma:capture-visible'; rect: { x: number; y: number; width: number; height: number } }
  | { type: 'koma:download'; dataUrl: string; filename: string }
  | {
      type: 'koma:api-request';
      path: string;
      method: string;
      headers?: Record<string, string>;
      jsonBody?: unknown;
      formFields?: Record<string, string>;
      files?: BackgroundApiFile[];
      /** Return the response body as a data URL instead of parsed JSON. */
      binary?: boolean;
      timeoutMs?: number;
    };

export type BackgroundResponse =
  | { ok: true; dataUrl: string }
  | { ok: true; saved: true }
  | { ok: true; status: number; data: unknown }
  | { ok: true; status: number; dataUrl: string }
  | { ok: false; error: string };
