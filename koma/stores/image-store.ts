import { MiniStore } from './create-store';
import type { DetectedImage, ImageKind, TextRegion } from '~/types/image';

interface CandidateRecord extends DetectedImage {
  /** Null for screenshot captures, which have no page element. */
  element: HTMLElement | null;
  naturalWidth: number;
  naturalHeight: number;
  regions?: TextRegion[];
  blob?: Blob;
  jobImageId?: string;
  /** Backend image_id returned by the primary OCR API. */
  backendImageId?: string;
  order: number;
}

export interface CandidateSnapshot extends DetectedImage {
  regions?: TextRegion[];
  naturalWidth?: number;
  naturalHeight?: number;
}

type Patch = Partial<Omit<DetectedImage, 'id'>> & {
  regions?: TextRegion[];
  blob?: Blob;
  jobImageId?: string;
  backendImageId?: string;
  naturalWidth?: number;
  naturalHeight?: number;
};

/**
 * Single source of truth for detected/selected images.
 * DOM element references live here only; React receives snapshots.
 */
class ImageStore extends MiniStore {
  private records = new Map<string, CandidateRecord>();
  private byElement = new WeakMap<HTMLElement, string>();
  private orderCounter = 0;

  idForElement(el: HTMLElement, _src?: string): string | undefined {
    // Identity is the DOM element: the same URL may legitimately appear twice
    // on a page (e.g. an <img> page and a background-image page reusing it).
    void _src;
    return this.byElement.get(el);
  }

  has(el: HTMLElement, src: string): boolean {
    return this.idForElement(el, src) !== undefined;
  }

  add(input: { element: HTMLElement; kind: ImageKind; src: string; width: number; height: number }): string {
    const existing = this.idForElement(input.element, input.src);
    if (existing) {
      // Re-scan of the same element (e.g. after lazy load): refresh the
      // source AND measurements — the first sighting may have had 0/stale
      // natural size. Selection/status are preserved untouched.
      const patch: Patch = {};
      if (input.src) patch.src = input.src;
      if (input.width > 0) { patch.width = input.width; patch.naturalWidth = input.width; }
      if (input.height > 0) { patch.height = input.height; patch.naturalHeight = input.height; }
      if (Object.keys(patch).length) this.patch(existing, patch);
      return existing;
    }
    const id = `img-${++this.orderCounter}-${Math.random().toString(36).slice(2, 8)}`;
    const rec: CandidateRecord = {
      id,
      element: input.element,
      kind: input.kind,
      src: input.src,
      width: input.width,
      height: input.height,
      naturalWidth: input.width,
      naturalHeight: input.height,
      selected: true,
      status: 'idle',
      showingOriginal: true,
      order: this.orderCounter,
    };
    this.records.set(id, rec);
    this.byElement.set(input.element, id);
    this.emit();
    return id;
  }

  /** Adds a user-confirmed screenshot region as a selected candidate. */
  addScreenshot(blob: Blob, width: number, height: number): string {
    const id = `shot-${++this.orderCounter}-${Math.random().toString(36).slice(2, 8)}`;
    const rec: CandidateRecord = {
      id,
      element: null,
      kind: 'screenshot',
      src: URL.createObjectURL(blob),
      width,
      height,
      naturalWidth: width,
      naturalHeight: height,
      selected: true,
      status: 'idle',
      showingOriginal: true,
      blob,
      order: this.orderCounter,
    };
    this.records.set(id, rec);
    this.emit();
    return id;
  }

  patch(id: string, p: Patch) {
    const rec = this.records.get(id);
    if (!rec) return;
    Object.assign(rec, p);
    this.emit();
  }

  get(id: string): CandidateRecord | undefined {
    return this.records.get(id);
  }

  list(): CandidateSnapshot[] {
    return [...this.records.values()]
      .sort((a, b) => a.order - b.order)
      .map(({ element: _el, blob: _b, jobImageId: _j, backendImageId: _bi, ...snap }) => snap);
  }

  selected(): CandidateSnapshot[] {
    return this.list().filter((c) => c.selected);
  }

  async useSnapshot(): Promise<CandidateSnapshot[]> {
    return this.list();
  }

  useCandidates(): CandidateSnapshot[] {
    this.useVersion();
    return this.list();
  }

  private prunePaused = false;

  /** Pause pruning while a screenshot capture session is running: virtualized
   *  readers remove elements mid-scroll, and deleting the candidate record
   *  mid-capture would lose its preview/status. Resumed by the extractor. */
  setPrunePaused(paused: boolean) {
    this.prunePaused = paused;
  }

  /** Drop records whose element left the document (called by the observer). */
  pruneDetached() {
    if (this.prunePaused) return;
    let changed = false;
    for (const [id, rec] of this.records) {
      if (rec.element && !rec.element.isConnected) {
        this.records.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  clear() {
    this.records.clear();
    this.emit();
  }
}

export const imageStore = new ImageStore();
export type { CandidateRecord };
