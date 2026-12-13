import { translationApi } from './translation-api';
import type { CreditEstimate } from '~/types/translation';

export class InsufficientCreditsError extends Error {}

export const creditService = {
  async getBalance(): Promise<number> {
    return translationApi.getBalance();
  },

  async getEstimate(imageCount: number): Promise<CreditEstimate> {
    return translationApi.getEstimate(imageCount);
  },

  /** Validates against the backend estimate; throws InsufficientCreditsError. */
  async ensureCredits(imageCount: number): Promise<CreditEstimate> {
    const estimate = await translationApi.getEstimate(imageCount);
    if (estimate.estimatedCost != null && estimate.balance < estimate.estimatedCost) {
      throw new InsufficientCreditsError(
        `Not enough credits: this needs ${estimate.estimatedCost}, you have ${estimate.balance}.`,
      );
    }
    return estimate;
  },
};
