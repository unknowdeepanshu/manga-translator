import { useSyncExternalStore } from 'react';

/** Minimal observable store (no extra dependency). Version-bumped snapshots. */
export class MiniStore {
  private listeners = new Set<() => void>();
  version = 0;

  protected emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  getVersion = () => this.version;

  protected useVersion(): number {
    return useSyncExternalStore(this.subscribe, this.getVersion, this.getVersion);
  }
}
