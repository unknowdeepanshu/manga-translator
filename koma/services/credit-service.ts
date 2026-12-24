import { translationApi } from './translation-api';
import type { CreditEstimate } from '~/types/translation';

export class InsufficientCreditsError extends Error {}

// CreditEstimate is the camelCase client shape (translationApi.getEstimate
// already maps the snake_case wire fields); the cache stores that shape
// plus its fetch time so cached entries can be returned as-is.
interface EstimateCacheEntry extends CreditEstimate {
  timestamp: number;
}

/** Default TTL: 5 minutes. */
const ESTIMATE_CACHE_TTL_MS = 5 * 60 * 1000;

// Shared cache for /credits/estimate responses, keyed by imageCount.
const estimateCache: Map<number, EstimateCacheEntry> = new Map();

export const creditService = {
  async getBalance(): Promise<number> {
    return translationApi.getBalance();
  },

  async getEstimate(imageCount: number): Promise<CreditEstimate> {
    return translationApi.getEstimate(imageCount);
  },

  /** Cached estimate look-up to avoid redundant /credits/estimate calls. */
  async ensureCredits(imageCount: number): Promise<CreditEstimate> {
    // Check cache first.
    const cached = estimateCache.get(imageCount);
    if (cached && Date.now() - cached.timestamp < ESTIMATE_CACHE_TTL_MS) {
      return cached;
    }
    const estimate = await translationApi.getEstimate(imageCount);
    // Store in cache.
    const entry: EstimateCacheEntry = { ...estimate, timestamp: Date.now() };
    estimateCache.set(imageCount, entry);
    return estimate;
  },
};
