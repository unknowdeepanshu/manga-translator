import { MiniStore } from './create-store';
import type { JobStatus } from '~/types/translation';

export type PanelStep = 'images' | 'settings' | 'processing';

interface TranslationState {
  step: PanelStep;
  jobId?: string;
  jobStatus?: JobStatus;
  targetLang: string;
  error?: string;
  busy: boolean;
}

class TranslationStore extends MiniStore {
  state: TranslationState = { step: 'images', targetLang: 'en', busy: false };

  set(patch: Partial<TranslationState>) {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  useTranslationState(): TranslationState {
    this.useVersion();
    return this.state;
  }
}

export const translationStore = new TranslationStore();
