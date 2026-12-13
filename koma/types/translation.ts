import type { TextRegion } from './image';

export const TARGET_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Español' },
  { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' },
  { code: 'pt', label: 'Português' },
  { code: 'it', label: 'Italiano' },
  { code: 'id', label: 'Bahasa Indonesia' },
  { code: 'vi', label: 'Tiếng Việt' },
  { code: 'th', label: 'ไทย' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'zh-CN', label: '简体中文' },
] as const;

export type TargetLanguage = (typeof TARGET_LANGUAGES)[number]['code'];

/** Contract: see backend/API.md. Source language is detected by the backend. */
export interface CreditEstimate {
  balance: number;
  imageCount: number;
  /** null when the backend does not provide an estimate. Never invented client-side. */
  estimatedCost: number | null;
  costPerImage: number | null;
}

export type JobStatus = 'queued' | 'processing' | 'completed' | 'completed_with_errors' | 'failed' | 'cancelled';
export type JobImageStatus =
  | 'queued' | 'preprocessing' | 'detecting' | 'ocr' | 'translating' | 'rendering' | 'done' | 'failed';

export interface JobImageResult {
  imageId: string;
  status: JobImageStatus;
  progress: number;
  error?: string;
  /** Path relative to the API base, e.g. /jobs/<id>/results/<imageId>. */
  resultUrl?: string;
  regions?: TextRegion[];
}

export interface TranslationJob {
  jobId: string;
  status: JobStatus;
  targetLang: string;
  sourceLang?: string | null;
  images: JobImageResult[];
  creditsRemaining?: number;
  error?: string;
}

export interface TranslationHistoryItem {
  jobId: string;
  status: JobStatus;
  targetLang: string;
  sourceLang?: string | null;
  imageCount: number;
  createdAt: string;
}
