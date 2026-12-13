import { getApiBase } from './api-config';
import { authService, errorText } from './auth-service';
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await authService.getAccessToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (init?.body && typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  const res = await fetch(`${await getApiBase()}${path}`, { ...init, headers });
  if (!res.ok) throw new ApiError(res.status, await errorText(res));
  return (await res.json()) as T;
}

interface RawRegion {
  id: string; text: string; x: number; y: number; width: number; height: number;
  font_size?: number; fontSize?: number; font_family?: string; fontFamily?: string;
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
        id: r.id, text: r.text, x: r.x, y: r.y, width: r.width, height: r.height,
        fontSize: r.font_size ?? r.fontSize ?? 14,
        fontFamily: r.font_family ?? r.fontFamily ?? undefined,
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
    const form = new FormData();
    files.forEach((f) => form.append('images', f.blob, f.filename));
    form.append('target_lang', targetLang);
    return mapJob(await request<RawJob>('/jobs', { method: 'POST', body: form }));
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
    const token = await authService.getAccessToken();
    const absolute = resultUrl.startsWith('http') ? resultUrl : `${await getApiBase()}${resultUrl}`;
    const res = await fetch(absolute, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new ApiError(res.status, await errorText(res));
    return res.blob();
  },

  /** Dodo Payments checkout (backend integration point; 503 until configured). */
  async createCheckout(packId: string): Promise<string> {
    const data = await request<{ checkout_url: string }>('/payments/dodo/checkout', {
      method: 'POST', body: JSON.stringify({ pack_id: packId }),
    });
    return data.checkout_url;
  },
};
