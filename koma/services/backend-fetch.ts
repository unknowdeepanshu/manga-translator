import { getApiBase } from './api-config';
import type { BackgroundResponse } from '~/types/messages';

/**
 * Backend HTTP helper that works from every extension context.
 *
 * Fetches made from the in-page panel (content script) carry the PAGE's
 * origin, which the backend's CORS policy rejects (preflight 400) — the
 * upload then appears stuck. Calls from the popup/background carry the
 * chrome-extension:// origin and are allowed directly. So: page-context
 * calls are relayed through the background service worker
 * ('koma:api-request'), whose fetches use the extension origin.
 */

export interface BackendFileInput {
  field: string;
  blob: Blob;
  filename: string;
}

export interface BackendFetchInit {
  method?: string;
  headers?: Record<string, string>;
  jsonBody?: unknown;
  formFields?: Record<string, string>;
  files?: BackendFileInput[];
  timeoutMs?: number;
}

export interface BackendFetchResult {
  status: number;
  data: unknown;
}

function inPageContext(): boolean {
  return (
    typeof window !== 'undefined' &&
    !window.location.protocol.startsWith('chrome-extension:') &&
    !window.location.protocol.startsWith('moz-extension:')
  );
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

async function viaBackground<T extends { ok: true }>(
  request: Record<string, unknown>
): Promise<T> {
  const response = (await chrome.runtime.sendMessage(request)) as BackgroundResponse | undefined;
  if (!response) throw new Error('Backend request failed: no response from the extension background worker.');
  if (!response.ok) throw new Error(response.error);
  return response as unknown as T;
}

export async function backendFetchJson(path: string, init: BackendFetchInit = {}): Promise<BackendFetchResult> {
  const timeoutMs = init.timeoutMs ?? 120_000;
  if (inPageContext()) {
    const files = init.files?.length
      ? await Promise.all(
          init.files.map(async (f) => ({
            field: f.field,
            filename: f.filename,
            contentType: f.blob.type || 'application/octet-stream',
            dataBase64: await blobToBase64(f.blob),
          }))
        )
      : undefined;
    const response = await viaBackground<{ ok: true; status: number; data: unknown }>({
      type: 'koma:api-request',
      path,
      method: init.method ?? 'GET',
      headers: init.headers,
      jsonBody: init.jsonBody,
      formFields: init.formFields,
      files,
      timeoutMs,
    });
    return { status: response.status, data: response.data };
  }
  const headers = new Headers(init.headers);
  const fetchInit: RequestInit = {
    method: init.method ?? 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (init.jsonBody !== undefined) {
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    fetchInit.body = JSON.stringify(init.jsonBody);
  } else if (init.files?.length) {
    const form = new FormData();
    for (const [key, value] of Object.entries(init.formFields ?? {})) form.append(key, value);
    for (const f of init.files) form.append(f.field, f.blob, f.filename);
    fetchInit.body = form;
  }
  const res = await fetch(`${await getApiBase()}${path}`, fetchInit);
  const data = (await res.json().catch(() => null)) as unknown;
  return { status: res.status, data };
}

export async function backendFetchBinary(path: string, headers: Record<string, string> = {}): Promise<Blob> {
  if (inPageContext()) {
    const response = await viaBackground<{ ok: true; status: number; dataUrl: string }>({
      type: 'koma:api-request',
      path,
      method: 'GET',
      headers,
      binary: true,
      timeoutMs: 120_000,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Request failed (${response.status})`);
    }
    return (await fetch(response.dataUrl)).blob();
  }
  const res = await fetch(`${await getApiBase()}${path}`, {
    headers,
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.blob();
}

/** Human-readable backend error detail from a parsed response body. */
export function backendErrorDetail(data: unknown, status: number): string {
  const body = data as { detail?: unknown; error?: { message?: string } } | null;
  if (typeof body?.detail === 'string') return body.detail;
  if (Array.isArray(body?.detail)) {
    return body.detail
      .map((d) => (typeof d === 'object' && d !== null && 'msg' in d ? String((d as { msg: unknown }).msg) : 'Invalid request'))
      .join('; ');
  }
  return body?.error?.message ?? `Request failed (${status})`;
}
