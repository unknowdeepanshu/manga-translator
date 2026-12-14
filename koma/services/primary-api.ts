import { getApiBase, resolveBackendUrl } from './api-config';
import { ApiError } from './translation-api';
import { authService, errorText } from './auth-service';
import type { TextAlign, TextRegion } from '~/types/image';

/**
 * Typed client for the three primary backend APIs:
 *   POST /ocr/detect
 *   POST /text-removal/apply
 *   POST /translation/overlay
 *
 * Image processing and frontend rendering are deliberately separate: the
 * overlay endpoint returns CSS-ready JSON and never draws text onto the image.
 */
export interface Position {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PrimaryOcrTextRegion {
  region_id: string;
  original_text: string;
  bbox: number[];
  polygon?: number[][] | null;
  position: Position;
  source_language: string;
  region_type: string;
  confidence: number;
  orientation: string;
  reading_direction: string;
  bubble_id?: string | null;
  enabled?: boolean;
}

export interface PrimaryOcrResponse {
  success: boolean;
  request_id: string;
  job_id: string;
  image_id: string;
  image: { width: number; height: number; url?: string | null };
  image_url?: string;
  source_language: string;
  source_language_code: string;
  target_language: string;
  text_regions: PrimaryOcrTextRegion[];
  warnings: string[];
  processing_time_ms: number;
}

export interface PrimaryTextRemovalResponse {
  success: boolean;
  request_id: string;
  job_id: string;
  image_id: string;
  image: { width: number; height: number; url?: string | null };
  status: string;
  cleaned_image_url: string;
  method: string;
  processed_region_ids: string[];
  regions: Array<{
    region_id: string;
    status: string;
    removed: boolean;
    mask_pixels?: number;
    mask_coverage?: number | null;
  }>;
  mask_pixels: number;
  mask_url?: string | null;
  mask_overlay_url?: string | null;
  warnings: string[];
  processing_time_ms: number;
}

export interface OverlayStyle {
  position?: string;
  left?: string;
  top?: string;
  width?: string;
  height?: string;
  fontFamily?: string;
  fontSize?: string;
  fontWeight?: string;
  color?: string;
  textAlign?: string;
  lineHeight?: string;
  whiteSpace?: string;
  overflowWrap?: string;
  writingMode?: string;
  display?: string;
  alignItems?: string;
  justifyContent?: string;
  padding?: string;
  boxSizing?: string;
}

export interface OverlayTextRegion {
  region_id: string;
  source_region_ids?: string[];
  original_text: string;
  translated_text: string;
  region_type: string;
  position: Position;
  style: OverlayStyle;
  render: {
    enabled: boolean;
    fitText: boolean;
    preserveLineBreaks: boolean;
    maxFontSize: number;
    minFontSize: number;
  };
  direction: 'horizontal' | 'vertical';
  confidence?: number | null;
}

export interface TranslationOverlayResponse {
  success: boolean;
  request_id: string;
  job_id: string;
  image_id?: string | null;
  image: { width: number; height: number; url?: string | null };
  source_language: string;
  target_language: string;
  text_regions: OverlayTextRegion[];
  provider?: string | null;
  warnings: string[];
  processing_time_ms: number;
}

export interface DetectOptions {
  targetLanguage?: string;
  sourceLanguage?: string;
  confidenceThreshold?: number;
  includePolygon?: boolean;
  maxRegions?: number;
}

export interface OverlayOptions {
  provider?: string;
  context?: string;
  fontFamily?: string;
  minFontSize?: number;
  maxFontSize?: number;
  writingMode?: 'auto' | 'horizontal' | 'vertical';
  render?: boolean;
}

function parsePx(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeAlign(value: string | undefined): TextAlign {
  return value === 'left' || value === 'right' ? value : 'center';
}

/** Convert a backend overlay region into the extension's editable shape. */
export function toTextRegion(region: OverlayTextRegion): TextRegion {
  const style = region.style ?? {};
  const fontSize = parsePx(style.fontSize, Math.max(10, Math.round(region.position.height * 0.45)));
  return {
    id: region.region_id,
    originalText: region.original_text,
    text: region.translated_text,
    x: region.position.x,
    y: region.position.y,
    width: Math.max(1, region.position.width),
    height: Math.max(1, region.position.height),
    fontSize,
    fontFamily: style.fontFamily,
    color: style.color || '#242321',
    textAlign: normalizeAlign(style.textAlign),
    lineHeight: Number.parseFloat(style.lineHeight ?? '1.3') || 1.3,
    offsetX: 0,
    offsetY: 0,
    hidden: region.render ? !region.render.enabled : false,
    regionType: region.region_type,
    direction: region.direction === 'vertical' ? 'vertical' : 'horizontal',
    enabled: region.render?.enabled ?? true,
  };
}

const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 360_000;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * POST/GET with bounded retries for the two transient failures that matter in
 * practice: network hiccups and the backend's queue backpressure (503 with
 * Retry-After). Permanent errors are surfaced immediately.
 */
async function request<T>(path: string, init?: RequestInit, attempt = 0): Promise<T> {
  const token = await authService.getAccessToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init?.body && typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const url = `${await getApiBase()}${path}`;

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers,
      signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (attempt < MAX_RETRIES && !isAbortError(error)) {
      await delay(800 * 2 ** attempt);
      return request<T>(path, init, attempt + 1);
    }
    throw new ApiError(
      0,
      isAbortError(error)
        ? 'The Koma backend took too long to respond. Please retry.'
        : 'Could not reach the Koma backend. Check the API URL in the Koma popup and that the server is running.',
    );
  }

  if (res.status === 503 && attempt < MAX_RETRIES) {
    const retryAfter = Number.parseFloat(res.headers.get('Retry-After') ?? '');
    await delay((Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1) * 1000 * (attempt + 1));
    return request<T>(path, init, attempt + 1);
  }
  if (!res.ok) throw new ApiError(res.status, await errorText(res));
  return (await res.json()) as T;
}

export const primaryApi = {
  /** Upload an image and run text/bubble detection + OCR. */
  async detect(blob: Blob, filename: string, options: DetectOptions = {}): Promise<PrimaryOcrResponse> {
    const form = new FormData();
    form.append('file', blob, filename);
    if (options.targetLanguage) form.append('target_language', options.targetLanguage);
    if (options.sourceLanguage) form.append('source_language', options.sourceLanguage);
    if (options.confidenceThreshold != null) {
      form.append('confidence_threshold', String(options.confidenceThreshold));
    }
    form.append('include_polygon', String(options.includePolygon ?? true));
    if (options.maxRegions != null) form.append('max_regions', String(options.maxRegions));
    return request('/ocr/detect', { method: 'POST', body: form });
  },

  /** Remove original text for an image that already has stored OCR results. */
  async removeText(
    imageId: string,
    options: { regionIds?: string[]; expandPx?: number; method?: 'telea' | 'ns' | 'lama' } = {},
  ): Promise<PrimaryTextRemovalResponse> {
    const body: Record<string, unknown> = { image_id: imageId };
    if (options.regionIds?.length) body.region_ids = options.regionIds;
    if (options.expandPx != null) body.expand_px = options.expandPx;
    if (options.method) body.method = options.method;
    return request('/text-removal/apply', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  /** Translate stored OCR regions and return editable CSS overlay JSON. */
  async overlay(
    imageId: string,
    targetLanguage: string,
    options: OverlayOptions = {},
  ): Promise<TranslationOverlayResponse> {
    const body: Record<string, unknown> = {
      image_id: imageId,
      target_language: targetLanguage,
    };
    if (options.provider) body.provider = options.provider;
    if (options.context) body.context = options.context;
    if (options.fontFamily) body.font_family = options.fontFamily;
    if (options.minFontSize != null) body.min_font_size = options.minFontSize;
    if (options.maxFontSize != null) body.max_font_size = options.maxFontSize;
    if (options.writingMode) body.writing_mode = options.writingMode;
    if (options.render != null) body.render = options.render;
    return request('/translation/overlay', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  /** Fetch a cleaned/translated artifact from the backend. */
  async fetchArtifact(path: string): Promise<Blob> {
    const token = await authService.getAccessToken();
    const url = await resolveBackendUrl(path);
    const res = await fetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new ApiError(res.status, await errorText(res));
    return res.blob();
  },

  /** Backend health probe used by the panel to show clear connection errors. */
  async health(): Promise<{ status?: string }> {
    return request('/health');
  },
};
