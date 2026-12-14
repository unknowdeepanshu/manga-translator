/**
 * Data shapes returned by this website's API routes. All values originate
 * from the FastAPI backend (accounts/credits/jobs) — the website only
 * aggregates them for display.
 */

export interface UserInfo {
  credits: number;
  translatedImages: number;
  successfulTranslations: number;
  failedTranslations: number;
}

export interface RecentActivityItem {
  id: string;
  /** Backend job id (jobs are the unit of translation history). */
  jobId: string;
  targetLang: string;
  imageCount: number;
  status: string;
  /** True when the job completed without errors. */
  success: boolean;
  timestamp: string;
}

export interface DashboardData {
  user: { id: string; email: string };
  userInfo: UserInfo;
  recentActivity: RecentActivityItem[];
}

export interface CreditEntry {
  id: string;
  amount: number;
  type: "spent" | "earned" | "topup";
  /** Backend ledger kind: signup_bonus | job_charge | job_refund | purchase. */
  kind?: string;
  jobId?: string | null;
  timestamp: string;
  description: string;
}

export interface CreditsData {
  user: { id: string; email: string };
  credits: number;
  /** Alias kept for consumers of the original response shape. */
  balance: number;
  costPerImage: number;
  translatedImages: number;
  successfulTranslations: number;
  failedTranslations: number;
  history: CreditEntry[];
}

export interface HealthModule {
  id: string;
  name: string;
  ready: boolean;
}

export interface HealthData {
  status: string;
  backend: string;
  reachable: boolean;
  modules: HealthModule[];
  stats?: {
    images: number;
    ocr_success: number;
    ocr_failed: number;
    average_ms: Record<string, number>;
  };
  error?: string;
}
