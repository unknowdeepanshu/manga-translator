import { backendFetchBinary, backendFetchJson, backendErrorDetail, type BackendFileInput } from './backend-fetch';
import { getApiBase } from './api-config';
import { authService } from './auth-service';
import type {
  CreditEstimate, JobImageResult, TranslationHistoryItem, TranslationJob,
} from '~/types/translation';

/**
 * Typed client for the Python backend. Contract: backend/API.md.
 * Source language is never sent — the backend detects it.
 */
export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

interface RequestInitLite {
  method?: string;
  headers?: Record<string, string>;
  jsonBody?: unknown;
  formFields?: Record<string, string>;
  files?: BackendFileInput[];
}

async function request<T>(path: string, init: RequestInitLite = {}): Promise<T> {
  const call = async () => {
    const token = await authService.getAccessToken();
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      return await backendFetchJson(path, {
        method: init.method,
        headers,
        jsonBody: init.jsonBody,
        formFields: init.formFields,
        files: init.files,
        timeoutMs: 300_000,
      });
    } catch (e) {
      const timedOut = e instanceof DOMException && e.name === 'TimeoutError';
      throw new ApiError(
        0,
        timedOut
          ? 'The Koma backend took too long to respond. Please retry.'
          : 'Could not reach the Koma backend. Check the API URL in the Koma popup and that the server is running.'
      );
    }
  };
  let { status, data } = await call();
  // Access tokens are short-lived: on 401, rotate the refresh token once
  // and retry the request.
  if (status === 401 && (await authService.refreshSession())) {
    ({ status, data } = await call());
  }
  if (status < 200 || status >= 300) throw new ApiError(status, backendErrorDetail(data, status));
  return data as T;
}

interface RawRegion {
  id: string; text: string; original_text?: string; x: number; y: number; width: number; height: number;
  font_size?: number; fontSize?: number; font_family?: string; fontFamily?: string;
  /** Additive backend metadata (older backends omit these). */
  bbox?: [number, number, number, number];
  polygon?: Array<[number, number]>;
  confidence?: number | null;
  source_language?: string;
  source_language_code?: string;
  region_type?: string;
  bubble_id?: string | null;
  bubble_type?: string;
  orientation?: string;
  reading_direction?: string;
  enabled?: boolean;
  warnings?: string[];
  translated_text?: string;
}
interface RawJobImage {
  image_id: string; status: JobImageResult['status']; progress: number;
  error?: string; result_url?: string; regions?: RawRegion[];
}
interface RawJob {
  job_id: string; status: TranslationJob['status']; target_lang: string;
  source_lang?: string | null; error?: string; credits_remaining?: number;
  images: RawJobImage[];
}
interface RawEstimate {
  balance: number; image_count: number; estimated_cost: number | null; cost_per_image: number | null;
}

function mapJob(raw: RawJob): TranslationJob {
  return {
    jobId: raw.job_id,
    status: raw.status,
    targetLang: raw.target_lang,
    sourceLang: raw.source_lang,
    error: raw.error,
    creditsRemaining: raw.credits_remaining,
    images: (raw.images ?? []).map((im) => ({
      imageId: im.image_id,
      status: im.status,
      progress: im.progress,
      error: im.error,
      resultUrl: im.result_url,
      regions: im.regions?.map((r) => ({
        id: r.id, text: r.text, originalText: r.original_text ?? r.text,
        x: r.x, y: r.y, width: r.width, height: r.height,
        fontSize: r.font_size ?? r.fontSize ?? 14,
        fontFamily: r.font_family ?? r.fontFamily ?? undefined,
        regionType: r.region_type,
        direction: r.orientation === 'vertical' ? 'vertical' : 'horizontal',
        enabled: r.enabled,
      })),
    })),
  };
}

export const translationApi = {
  async me(): Promise<{ user: { id: string; email: string }; credits: number }> {
    return request('/me');
  },

  async getBalance(): Promise<number> {
    const me = await translationApi.me();
    return me.credits;
  },

  async getEstimate(imageCount: number): Promise<CreditEstimate> {
    const raw = await request<RawEstimate>(`/credits/estimate?image_count=${imageCount}`);
    return {
      balance: raw.balance,
      imageCount: raw.image_count,
      estimatedCost: raw.estimated_cost ?? null,
      costPerImage: raw.cost_per_image ?? null,
    };
  },

  async createJob(files: { blob: Blob; filename: string }[], targetLang: string): Promise<TranslationJob> {
    // One key per submission: a double-click/retry of this same call returns
    // the existing job instead of charging twice (backend-enforced).
    return mapJob(await request<RawJob>('/jobs', {
      method: 'POST',
      files: files.map((f) => ({ field: 'images', blob: f.blob, filename: f.filename })),
      formFields: { target_lang: targetLang },
      headers: { 'Idempotency-Key': crypto.randomUUID() },
    }));
  },

  async getJob(jobId: string): Promise<TranslationJob> {
    return mapJob(await request<RawJob>(`/jobs/${jobId}`));
  },

  async cancelJob(jobId: string): Promise<void> {
    await request(`/jobs/${jobId}/cancel`, { method: 'POST' });
  },

  async retryJob(jobId: string): Promise<TranslationJob> {
    return mapJob(await request<RawJob>(`/jobs/${jobId}/retry`, { method: 'POST' }));
  },

  async history(): Promise<TranslationHistoryItem[]> {
    const data = await request<{ jobs: Array<{
      job_id: string; status: TranslationHistoryItem['status']; target_lang: string;
      source_lang?: string | null; image_count: number; created_at: string;
    }> }>('/jobs');
    return data.jobs.map((j) => ({
      jobId: j.job_id, status: j.status, targetLang: j.target_lang,
      sourceLang: j.source_lang, imageCount: j.image_count, createdAt: j.created_at,
    }));
  },

  /** Result paths from the backend are relative to the API base. */
  async fetchResultBlob(resultUrl: string): Promise<Blob> {
    const base = await getApiBase();
    const path = resultUrl.startsWith('http')
      ? resultUrl.startsWith(base)
        ? resultUrl.slice(base.length)
        : new URL(resultUrl).pathname + new URL(resultUrl).search
      : resultUrl;
    const call = async () => {
      const token = await authService.getAccessToken();
      return backendFetchBinary(path, token ? { Authorization: `Bearer ${token}` } : {});
    };
    try {
      return await call();
    } catch (e) {
      if (await authService.refreshSession()) return call();
      throw e;
    }
  },

  /**
   * Local-testing top-up: credits are added directly by the backend
   * (no payment provider in this environment) and recorded in the ledger.
   */
  async devTopUp(amount: number): Promise<number> {
    const data = await request<{ balance: number }>('/credits/topup', {
      method: 'POST', jsonBody: { amount },
    });
    return data.balance;
  },
};
