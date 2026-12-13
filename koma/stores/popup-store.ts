import { MiniStore } from './create-store';

export const POPUP_ENABLED_KEY = 'koma:popup-enabled';
export const DEFAULT_POPUP_ENABLED = true;

/**
 * Single source of truth for floating-popup visibility.
 * Persisted in chrome.storage.local and synchronized across the toolbar popup,
 * every content script, and other tabs via chrome.storage.onChanged.
 */
class PopupStore extends MiniStore {
  enabled = DEFAULT_POPUP_ENABLED;
  loaded = false;
  private touched = false;

  constructor() {
    super();
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        const change = changes[POPUP_ENABLED_KEY];
        if (!change) return;
        this.apply(change.newValue !== false);
      });
    } catch { /* storage unavailable (tests/SSR) */ }
    void this.hydrate();
  }

  private apply(enabled: boolean) {
    if (this.loaded && this.enabled === enabled) return;
    this.enabled = enabled;
    this.loaded = true;
    this.emit();
  }

  private async hydrate() {
    let enabled = DEFAULT_POPUP_ENABLED;
    try {
      const stored = await chrome.storage.local.get(POPUP_ENABLED_KEY);
      enabled = stored?.[POPUP_ENABLED_KEY] !== false;
    } catch { /* keep default */ }
    if (this.touched) return; // a fast user toggle wins over the initial read
    this.apply(enabled);
  }

  setEnabled(enabled: boolean) {
    this.touched = true;
    this.apply(enabled);
    try {
      // Persisted so the choice survives reloads and browser restarts, and
      // chrome.storage.onChanged pushes it to every open tab instantly.
      void chrome.storage.local.set({ [POPUP_ENABLED_KEY]: enabled }).catch(() => { });
    } catch { /* storage unavailable */ }
  }

  usePopupState(): { enabled: boolean; loaded: boolean } {
    this.useVersion();
    return { enabled: this.enabled, loaded: this.loaded };
  }
}

export const popupStore = new PopupStore();
